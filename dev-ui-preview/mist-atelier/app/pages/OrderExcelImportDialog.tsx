import React from 'react';
import { ArrowRight, Download, ExternalLink, RotateCcw, Sparkles, Upload } from 'lucide-react';
import { ui, uiText, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { View } from '../../../../types';
import {
  Banner,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Field,
  Mono,
  Pill,
  Select,
  Tabs,
  TextInput,
  UploadZone,
  useToast,
  type Column,
} from '../../../../components/mist';
import { fmt } from '../data';
import { useNav } from '../nav';
import { activeCustomers } from '../runtime/activeCustomers';
import { handoffToFreshXiaozhuConversation, stableAssistantStorageScope, useAssistantConversation } from '../runtime/assistantConversation';
import { useOptionalMistSession } from '../runtime/auth';
import { defaultMemberId, workspaceMembers } from '../runtime/members';
import { useMistWorkspace } from '../runtime/workspace';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { isOrderWritableInScope } from './modules/PricingPage';
import { maxValidRevision } from './modules/useRevisionLock';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import {
  downloadOrderImportTemplate,
  parseOrderImportRows,
  parseSpreadsheetWorkbook,
  readBrowserSpreadsheetFile,
  type OrderImportDefaults,
  type OrderImportDiagnostics,
  type OrderImportParseResult,
  type ParsedOrderGroup,
  type ParsedOrderRow,
  type SpreadsheetWorkbookResult,
} from '../runtime/orderExcelImport';

type ImportExecutionRow = {
  groupKey: string;
  customerName: string;
  poNumber: string;
  type: 'garment' | 'fabric';
  lineCount: number;
  currency: string;
  totalAmount: number | null;
  status: 'success' | 'failed' | 'skipped';
  orderId?: string;
  error?: string;
};

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

export function OrderExcelImportDialog({
  open,
  onClose,
  defaultType,
  canWrite,
  workspaceRevision,
  onKeepOpenChange,
}: {
  open: boolean;
  onClose: () => void;
  defaultType: 'garment' | 'fabric';
  canWrite: boolean;
  workspaceRevision?: number;
  onKeepOpenChange?: (keepOpen: boolean) => void;
}) {
  const { go } = useNav();
  const toast = useToast();
  const locale = useInterfaceLanguage();
  const workspace = useMistWorkspace();
  const session = useOptionalMistSession();
  const sessionKey = session?.sessionKey ?? '';
  const userId = session?.user?.id != null ? String(session.user.id) : '';
  const workspaceId = workspace.workspace?.id ?? '';
  const scopeKey = `${sessionKey}:${userId}:${workspaceId}`;
  const renderedRevision = validRevision(workspaceRevision ?? workspace.workspace?.revision);
  const canCreateCustomer = !!session?.canAccessView?.(View.CRM) && !!session?.hasPermission?.('relations:write');
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canChangeOwner = !session || !!session.localMode || session.hasPermission('relations:admin');
  const importAccess = workspace.workspace?.access;
  const rawManageableCustomerIds = importAccess?.manageableCustomerIds;
  const manageableCustomerIds = React.useMemo(() => {
    if (!Array.isArray(rawManageableCustomerIds)) return undefined;
    const ids = new Set(rawManageableCustomerIds);
    const st = workspace.state;
    if (st && importAccess?.teamViews !== undefined) {
      const inTeamViews = (kind: string, recId?: string) =>
        Boolean(recId && Object.values(importAccess.teamViews ?? {}).some(refs => refs?.some(r => r.kind === kind && r.id === recId)));
      const collabOpps = (st.crm?.opportunities ?? []).filter(
        o => (Boolean(userId) && o.ownerId === userId) || inTeamViews('opportunity', o.id) || (o.customerId && ids.has(o.customerId)),
      );
      for (const o of collabOpps) if (o.customerId) ids.add(o.customerId);
      const writableDevIds = new Set<string>();
      for (const d of st.devs ?? []) {
        if ((Boolean(userId) && d.ownerId === userId) || inTeamViews('development', d.id) || collabOpps.some(o => (o.devIds ?? []).includes(d.id))) {
          writableDevIds.add(d.id);
          if (d.customerId) ids.add(d.customerId);
        }
      }
      for (const q of st.market?.quotations ?? []) {
        if (q.customerId && (inTeamViews('quotation', q.id) || collabOpps.some(o => (o.quotationIds ?? []).includes(q.id)) || (q.lines ?? []).some(l => Boolean(l.sourceDevId && !l.productId && writableDevIds.has(l.sourceDevId))))) {
          ids.add(q.customerId);
        }
      }
      for (const o of st.orders ?? []) {
        if (o.customerId && isOrderWritableInScope(o, st, importAccess, userId)) ids.add(o.customerId);
      }
    }
    return [...ids];
  }, [rawManageableCustomerIds, workspace.state, importAccess, userId]);
  const canAiChat = !!session?.hasPermission?.('ai:chat') && (!session.canAccessView || session.canAccessView(View.Assistant));
  const aiScope = `${sessionKey}:${workspaceId}`;
  const aiStorageScope = stableAssistantStorageScope(userId, workspaceId);
  const conversation = useAssistantConversation(aiScope, aiStorageScope);
  const rowSep = locale === 'en-US' ? ', ' : '、';
  const members = React.useMemo(
    () => workspaceMembers(workspace.workspace, workspace.state, session?.user),
    [workspace.workspace, workspace.state, session?.user],
  );
  const defaultOwnerId = React.useMemo(
    () => defaultMemberId(members, session?.user?.id),
    [members, session?.user?.id],
  );
  const customerOptions = React.useMemo(
    () =>
      canReadCustomers && workspace.state
        ? activeCustomers(workspace.state)
            .filter(c => !manageableCustomerIds || manageableCustomerIds.includes(c.id))
            .map(c => ({
              value: c.id,
              label: c.code ? `${c.name} (${c.code})` : c.name,
              preserveLabel: true,
            }))
        : [],
    [canReadCustomers, workspace.state, manageableCustomerIds],
  );
  const displayCustomerName = (name?: string) => (canReadCustomers ? (name || '') : (name ? uiText('已隐藏') : ''));

  const [pickerKey, setPickerKey] = React.useState(0);
  const [fileName, setFileName] = React.useState('');
  const [lastFile, setLastFile] = React.useState<File | null>(null);
  const [workbook, setWorkbook] = React.useState<SpreadsheetWorkbookResult | null>(null);
  const [activeSheet, setActiveSheet] = React.useState('');
  const [activeMatrix, setActiveMatrix] = React.useState<unknown[][] | null>(null);
  const [defaults, setDefaults] = React.useState<OrderImportDefaults>({});
  const [readError, setReadError] = React.useState('');
  const [failedDiagnostics, setFailedDiagnostics] = React.useState<OrderImportDiagnostics | null>(null);
  const [parsed, setParsed] = React.useState<OrderImportParseResult | null>(null);
  const [viewTab, setViewTab] = React.useState<'orders' | 'rows'>('orders');
  const [parsing, setParsing] = React.useState(false);
  const [importing, setImporting] = React.useState(false);
  const [progress, setProgress] = React.useState<{ current: number; total: number; label: string } | null>(null);
  const [results, setResults] = React.useState<ImportExecutionRow[] | null>(null);
  const canWriteRef = React.useRef(canWrite);
  canWriteRef.current = canWrite;
  const onKeepOpenChangeRef = React.useRef(onKeepOpenChange);
  onKeepOpenChangeRef.current = onKeepOpenChange;
  React.useEffect(() => {
    onKeepOpenChangeRef.current?.(importing || parsing || results !== null);
    return () => { onKeepOpenChangeRef.current?.(false); };
  }, [importing, parsing, results]);

  const hasStagedRows = Boolean(open && canWrite && !workspace.pending && !workspace.pendingCreate && !results && !importing && parsed && (parsed.groups.length > 0 || parsed.rows.length > 0));
  const unsaved = useUnsavedGuard({
    dirty: hasStagedRows,
    title: '关闭导入窗口？',
    body: '已解析的导入预览将会清空',
  });
  const requestClose = React.useCallback(() => {
    if (!importing && !parsing && !parsingRef.current) unsaved.guard(onClose);
  }, [importing, parsing, unsaved.guard, onClose]);

  const alive = React.useRef(true);
  const runningRef = React.useRef<symbol | null>(null);
  const parsingRef = React.useRef(false);
  const parseSeqRef = React.useRef(0);
  const activeScopeRef = React.useRef(scopeKey);
  const prevScopeRef = React.useRef(scopeKey);
  const prevOpenRef = React.useRef(false);
  const epochRef = React.useRef(0);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const openedRevisionRef = React.useRef<number | undefined>(undefined);
  const unsavedReleaseRef = React.useRef(unsaved.release);
  const unsavedRestoreRef = React.useRef(unsaved.restore);
  const hasStagedRowsRef = React.useRef(hasStagedRows);
  React.useLayoutEffect(() => {
    unsavedReleaseRef.current = unsaved.release;
    unsavedRestoreRef.current = unsaved.restore;
    hasStagedRowsRef.current = hasStagedRows;
  }, [unsaved.release, unsaved.restore, hasStagedRows]);
  const captureRevision = (): number | undefined => {
    const fromGetter = validRevision(workspace.getLiveRevision?.());
    const fromProp = renderedRevisionRef.current;
    const live = fromGetter !== undefined && fromProp !== undefined ? Math.max(fromGetter, fromProp) : (fromGetter ?? fromProp);
    const consumed = consumedRevisionRef.current;
    const activeConsumed = consumed !== undefined && live !== undefined && live > consumed ? undefined : consumed;
    const ack = ackRevisionRef.current;
    const candidate = live !== undefined && ack !== undefined ? Math.max(live, ack) : (ack ?? live);
    if (activeConsumed !== undefined && candidate !== undefined && candidate <= activeConsumed) return undefined;
    return candidate;
  };
  const resolveSubmitRevision = (openedRevision: number | undefined): number | undefined => {
    if (openedRevision === undefined) return undefined;
    const consumed = consumedRevisionRef.current;
    if (consumed !== undefined && openedRevision <= consumed) return undefined;
    return openedRevision;
  };
  const recordCommitted = (usedRevision: number | undefined, receipt: unknown): number | undefined => {
    const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
    if (nextRev !== undefined) {
      if (consumedRevisionRef.current !== undefined) {
        if (nextRev > consumedRevisionRef.current) consumedRevisionRef.current = undefined;
        else return undefined;
      }
      const live = renderedRevisionRef.current;
      const effective = Math.max(nextRev, live ?? 0, ackRevisionRef.current ?? 0);
      ackRevisionRef.current = live === undefined || effective > live ? effective : undefined;
      return effective;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined ? usedRevision : Math.max(consumedRevisionRef.current, usedRevision);
      if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= consumedRevisionRef.current) ackRevisionRef.current = undefined;
    }
    return undefined;
  };
  React.useLayoutEffect(() => {
    const scopeChanged = prevScopeRef.current !== scopeKey;
    const openChanged = prevOpenRef.current !== open;
    prevScopeRef.current = scopeKey;
    prevOpenRef.current = open;
    activeScopeRef.current = scopeKey;
    renderedRevisionRef.current = renderedRevision;
    if (scopeChanged) {
      epochRef.current += 1;
      runningRef.current = null;
      parseSeqRef.current += 1;
      parsingRef.current = false;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      openedRevisionRef.current = open ? validRevision(renderedRevision) : undefined;
      if (hasStagedRowsRef.current) unsavedReleaseRef.current();
      setImporting(false);
      setProgress(null);
      setFileName('');
      setLastFile(null);
      setWorkbook(null);
      setActiveSheet('');
      setActiveMatrix(null);
      setDefaults({});
      setReadError('');
      setFailedDiagnostics(null);
      setParsed(null);
      setViewTab('orders');
      setParsing(false);
      setResults(null);
      setPickerKey(k => k + 1);
      return;
    }
    if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
    if (ackRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision >= ackRevisionRef.current) {
      ackRevisionRef.current = undefined;
    }
    if (openChanged) {
      if (open) {
        openedRevisionRef.current = captureRevision();
      } else {
        epochRef.current += 1;
        runningRef.current = null;
        parseSeqRef.current += 1;
        parsingRef.current = false;
        openedRevisionRef.current = undefined;
        setParsing(false);
        setImporting(false);
        setProgress(null);
      }
    }
  }, [scopeKey, renderedRevision, open]);
  React.useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      epochRef.current += 1;
      parseSeqRef.current += 1;
      parsingRef.current = false;
    };
  }, []);

  const reset = React.useCallback((recapture = false) => {
    parseSeqRef.current += 1;
    parsingRef.current = false;
    if (recapture) openedRevisionRef.current = captureRevision();
    unsavedRestoreRef.current();
    setFileName('');
    setLastFile(null);
    setWorkbook(null);
    setActiveSheet('');
    setActiveMatrix(null);
    setDefaults({});
    setReadError('');
    setFailedDiagnostics(null);
    setParsed(null);
    setViewTab('orders');
    setParsing(false);
    setProgress(null);
    setResults(null);
    setPickerKey(k => k + 1);
  }, []);

  React.useEffect(() => {
    if (open) {
      reset();
    } else {
      parseSeqRef.current += 1;
      parsingRef.current = false;
    }
  }, [open, reset]);

  const applyParsedMatrix = React.useCallback(
    (matrix: unknown[][], nextDefaults: OrderImportDefaults, date1904?: boolean) => {
      if (!workspace.state) return;
      const trimmedDue = (nextDefaults.due ?? '').trim();
      if (trimmedDue && !isCalendarDay(trimmedDue)) {
        setParsed(null);
        setReadError(uiText('默认交期无效'));
        return;
      }
      const next = parseOrderImportRows(matrix, {
        state: workspace.state,
        members,
        defaultOwnerId,
        defaultType,
        defaults: nextDefaults,
        date1904,
        canChangeOwner,
        manageableCustomerIds,
        canReadCustomers,
      });
      if (next.fatalError) {
        setParsed(null);
        setFailedDiagnostics(next.diagnostics);
        setReadError(uiText(next.fatalError));
      } else {
        setReadError('');
        setFailedDiagnostics(null);
        unsavedRestoreRef.current();
        setParsed(next);
        setViewTab('orders');
      }
    },
    [workspace.state, members, defaultOwnerId, defaultType, canChangeOwner, manageableCustomerIds, canReadCustomers],
  );
  React.useEffect(() => {
    if (!canReadCustomers && defaults.customerId) {
      const { customerId: _drop, ...nextDefaults } = defaults;
      setDefaults(nextDefaults);
      if (activeMatrix) applyParsedMatrix(activeMatrix, nextDefaults, Boolean(workbook?.date1904));
    }
  }, [canReadCustomers, defaults, activeMatrix, workbook?.date1904, applyParsedMatrix]);

  const handleFiles = async (files: File[]) => {
    const file = files[0];
    if (!file || !workspace.state || importing || runningRef.current || parsing || parsingRef.current) return;
    const seq = ++parseSeqRef.current;
    parsingRef.current = true;
    setParsing(true);
    setFileName(file.name);
    setLastFile(file);
    setWorkbook(null);
    setActiveSheet('');
    setActiveMatrix(null);
    setDefaults({});
    setReadError('');
    setFailedDiagnostics(null);
    setResults(null);
    setProgress(null);
    try {
      const content = await readBrowserSpreadsheetFile(file);
      const wb = await parseSpreadsheetWorkbook(content, file.name);
      if (!alive.current || seq !== parseSeqRef.current) return;
      setWorkbook(wb);
      setActiveSheet(wb.activeSheet);
      setActiveMatrix(wb.matrix);
      applyParsedMatrix(wb.matrix, {}, wb.date1904);
    } catch (problem) {
      if (!alive.current || seq !== parseSeqRef.current) return;
      setWorkbook(null);
      setActiveSheet('');
      setActiveMatrix(null);
      setParsed(null);
      setFailedDiagnostics(null);
      setReadError(
        problem instanceof Error ? uiText(problem.message) : uiText('文件解析失败，请确认格式为 .xlsx / .xls / .csv'),
      );
    } finally {
      if (seq === parseSeqRef.current) {
        parsingRef.current = false;
        if (alive.current) {
          setParsing(false);
          setPickerKey(k => k + 1);
        }
      }
    }
  };

  const handleSheetChange = (nextSheet: string) => {
    if (!workbook || importing || parsing || parsingRef.current || nextSheet === activeSheet) return;
    try {
      const matrix = workbook.selectSheet(nextSheet);
      setActiveSheet(nextSheet);
      setActiveMatrix(matrix);
      setDefaults({});
      setResults(null);
      setProgress(null);
      applyParsedMatrix(matrix, {}, workbook.date1904);
    } catch (problem) {
      setActiveMatrix(null);
      setParsed(null);
      setFailedDiagnostics(null);
      setReadError(problem instanceof Error ? uiText(problem.message) : uiText('工作表切换失败'));
    }
  };

  const updateDefault = (patch: Partial<OrderImportDefaults>) => {
    if (!activeMatrix || importing || parsing || parsingRef.current) return;
    const nextDefaults = { ...defaults, ...patch };
    setDefaults(nextDefaults);
    applyParsedMatrix(activeMatrix, nextDefaults, workbook?.date1904);
  };

  const handoffToXiaozhu = () => {
    if (!canAiChat || !lastFile || importing || parsing || parsingRef.current) return;
    const domainLabel = defaultType === 'fabric' ? '面料' : '成衣';
    const sheetNote = activeSheet ? `（工作表：${activeSheet}）` : '';
    const missingNote = failedDiagnostics?.missingRequired.length
      ? `常规导入缺少必需列：${failedDiagnostics.missingRequired.join('、')}。`
      : '';
    const prompt = locale === 'en-US'
      ? `Please parse the attached ${defaultType} order spreadsheet "${lastFile.name}"${activeSheet ? ` (sheet: ${activeSheet})` : ''}, extract customer, PO#, season, delivery date, styles, descriptions, quantities, and unit prices into a structured summary for my confirmation without directly creating orders.`
      : `请帮我解析附件中的${domainLabel}订单表格「${lastFile.name}」${sheetNote}。${missingNote}请提取客户、PO号、季节、交期、款号、品名、数量与单价明细，整理为结构化清单供我核对确认，不要跳过确认直接建单。`;
    const res = handoffToFreshXiaozhuConversation({
      conversation,
      storageScope: aiStorageScope,
      question: prompt,
      files: [lastFile],
      go,
    });
    if (!res.ok) {
      toast(uiText(res.error), 'bad');
      return;
    }
    unsaved.release();
    onClose();
  };

  const defaultDueTrimmed = (defaults.due ?? '').trim();
  const defaultDueInvalid = Boolean(defaultDueTrimmed && !isCalendarDay(defaultDueTrimmed));
  const workspaceBlocked = workspace.saving || !!workspace.pending || !!workspace.pendingCreate;
  const runImport = async () => {
    if (defaultDueInvalid) {
      setReadError(uiText('默认交期无效'));
      return;
    }
    if (!canWrite || !parsed || !parsed.validGroups.length || importing || runningRef.current || parsingRef.current || workspaceBlocked) {
      return;
    }
    const queue = parsed.validGroups;
    const token = Symbol('orderImport');
    const boundScope = activeScopeRef.current;
    const boundEpoch = epochRef.current;
    let batchRevision = resolveSubmitRevision(openedRevisionRef.current);
    runningRef.current = token;
    setImporting(true);
    setResults(null);
    const out: ImportExecutionRow[] = [];

    try {
      for (let i = 0; i < queue.length; i++) {
        const group = queue[i];
        if (!alive.current || activeScopeRef.current !== boundScope || epochRef.current !== boundEpoch) break;
        if (!canWriteRef.current) {
          for (let j = i; j < queue.length; j++) {
            const rest = queue[j];
            out.push({
              groupKey: rest.groupKey,
              customerName: rest.customerName,
              poNumber: rest.poNumber,
              type: rest.type,
              lineCount: rest.lineCount,
              currency: rest.currency,
              totalAmount: rest.totalAmount,
              status: 'skipped',
              error: uiText('当前账号已失去订单写权限，已停止后续导入'),
            });
          }
          break;
        }
        const progressCustomer = displayCustomerName(group.customerName);
        setProgress({
          current: i + 1,
          total: queue.length,
          label: group.poNumber ? `${progressCustomer} · ${group.poNumber}` : progressCustomer,
        });
        try {
          const usedRevision = batchRevision;
          const command = {
            type: 'order.create' as const,
            payload: group.payload!,
          };
          const receipt = usedRevision === undefined
            ? await workspace.run(command)
            : await workspace.run(command, { expectedRevision: usedRevision });
          if (!alive.current || activeScopeRef.current !== boundScope || epochRef.current !== boundEpoch) break;
          const nextEffective = recordCommitted(usedRevision, receipt);
          if (nextEffective !== undefined) {
            batchRevision = batchRevision !== undefined ? Math.max(batchRevision, nextEffective) : nextEffective;
          } else {
            batchRevision = undefined;
          }
          const orderId = receipt.result.orderId ?? receipt.result.id;
          out.push({
            groupKey: group.groupKey,
            customerName: group.customerName,
            poNumber: group.poNumber,
            type: group.type,
            lineCount: group.lineCount,
            currency: group.currency,
            totalAmount: group.totalAmount,
            status: 'success',
            orderId,
          });
        } catch (problem) {
          if (!alive.current || activeScopeRef.current !== boundScope || epochRef.current !== boundEpoch) break;
          const errObj = problem as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
          if (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') {
            consumedRevisionRef.current = undefined;
            const liveNow = maxValidRevision(workspace.getLiveRevision?.(), captureRevision());
            if (liveNow !== undefined) {
              renderedRevisionRef.current = liveNow;
              batchRevision = liveNow;
              openedRevisionRef.current = liveNow;
            }
          }
          const msg = problem instanceof Error ? uiText(problem.message) : uiText('订单创建失败');
          out.push({
            groupKey: group.groupKey,
            customerName: group.customerName,
            poNumber: group.poNumber,
            type: group.type,
            lineCount: group.lineCount,
            currency: group.currency,
            totalAmount: group.totalAmount,
            status: 'failed',
            error: msg,
          });
          // 若服务端返回未确认挂起状态，暂停后续提交以避免连锁冲突
          if ((problem as { mistPendingCommand?: unknown })?.mistPendingCommand) {
            for (let j = i + 1; j < queue.length; j++) {
              const rest = queue[j];
              out.push({
                groupKey: rest.groupKey,
                customerName: rest.customerName,
                poNumber: rest.poNumber,
                type: rest.type,
                lineCount: rest.lineCount,
                currency: rest.currency,
                totalAmount: rest.totalAmount,
                status: 'skipped',
                error: uiText('上一笔请求结果待核对，已暂停后续导入'),
              });
            }
            break;
          }
        }
      }
      if (!alive.current || activeScopeRef.current !== boundScope || epochRef.current !== boundEpoch) return;
      if (hasStagedRowsRef.current) unsavedReleaseRef.current();
      setResults(out);
      const okCount = out.filter(r => r.status === 'success').length;
      const failCount = out.length - okCount;
      if (okCount > 0 && failCount === 0) {
        toast(okCount === 1 ? uiText('已导入 1 单订单草稿') : ui`已导入 ${okCount} 单订单草稿`);
      } else if (okCount > 0) {
        toast(ui`成功 ${okCount} 单，失败 ${failCount} 单`);
      }
    } finally {
      if (runningRef.current === token) runningRef.current = null;
      if (alive.current && activeScopeRef.current === boundScope && epochRef.current === boundEpoch) {
        setImporting(false);
        setProgress(null);
      }
    }
  };

  const duplicatePoCount = parsed?.groups.filter(g => g.duplicatePoOrderCodes.length > 0).length ?? 0;
  const activeDiagnostics = parsed?.diagnostics ?? failedDiagnostics;
  const blockedOnlyByCustomer =
    !parsed &&
    !!failedDiagnostics &&
    failedDiagnostics.missingRequiredKeys.length === 1 &&
    failedDiagnostics.missingRequiredKeys[0] === 'customer';
  const showCustomerDefault =
    canReadCustomers && (Boolean(activeDiagnostics?.missingDefaultableKeys.includes('customer')) || Boolean(defaults.customerId));
  const showSeasonDefault =
    Boolean(activeDiagnostics?.missingDefaultableKeys.includes('season')) || Boolean(defaults.season);
  const showDueDefault =
    Boolean(activeDiagnostics?.missingDefaultableKeys.includes('due')) || Boolean(defaults.due);
  const showPoDefault =
    Boolean(activeDiagnostics?.missingDefaultableKeys.includes('poNumber')) || Boolean(defaults.poNumber);
  const showDefaultsBar =
    !results &&
    !!activeMatrix &&
    ((blockedOnlyByCustomer && canReadCustomers) || defaultDueInvalid || (!!parsed && (showCustomerDefault || showSeasonDefault || showDueDefault || showPoDefault)));

  const orderColumns: Column<ParsedOrderGroup>[] = [
    {
      key: 'po',
      header: uiText('PO / 客户'),
      width: 'minmax(128px, 1.3fr)',
      render: g => (
        <div className="mist-col" style={{ gap: 2 }}>
          <Mono preserve>{g.poNumber || '—'}</Mono>
          <span className="mist-cell-sub">{displayCustomerName(g.customerName)}</span>
        </div>
      ),
    },
    {
      key: 'scope',
      header: uiText('板块 / 贸易'),
      width: '82px',
      render: g => (
        <div className="mist-col" style={{ gap: 2 }}>
          <span>{uiText(g.type === 'fabric' ? '面料' : '成衣')}</span>
          <span className="mist-cell-sub">{uiText(g.tradeScope === 'domestic' ? '国内贸易' : '外贸出口')}</span>
        </div>
      ),
    },
    {
      key: 'season',
      header: uiText('季节 / 交期'),
      width: '92px',
      render: g => (
        <div className="mist-col" style={{ gap: 2 }}>
          <span>{g.season || '—'}</span>
          <span className="mist-cell-sub">{g.due || '—'}</span>
        </div>
      ),
    },
    {
      key: 'lines',
      header: uiText('条目 / 数量'),
      width: '90px',
      align: 'right',
      render: g => (
        <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}>
          <span className="mist-num">{g.totalQtySummary}</span>
          <span className="mist-cell-sub">
            {g.lineCount === 1 ? uiText('1 个条目') : ui`${g.lineCount} 个条目`}
          </span>
        </div>
      ),
    },
    {
      key: 'amount',
      header: uiText('金额'),
      width: '88px',
      align: 'right',
      render: g => (
        <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}>
          <span className="mist-num">{g.totalAmount !== null ? fmt(g.totalAmount, 2) : '—'}</span>
          <span className="mist-cell-sub">{g.currency || '—'}</span>
        </div>
      ),
    },
    {
      key: 'owner',
      header: uiText('负责人'),
      width: '68px',
      hideOnMobile: true,
      preserveCell: true,
      render: g => g.ownerName || '—',
    },
    {
      key: 'status',
      header: uiText('校验结果'),
      width: 'minmax(196px, 1.9fr)',
      render: g => (
        <div className="mist-col" style={{ gap: 4 }}>
          <div className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <Pill tone={!g.valid ? 'bad' : g.warnings.length ? 'warn' : 'ok'}>
              {uiText(!g.valid ? '待修正' : g.duplicatePoOrderCodes.length ? '重复 PO' : '可导入')}
            </Pill>
            <span className="mist-cell-sub">{ui`第 ${g.rowNumbers.join(rowSep)} 行`}</span>
          </div>
          {g.errors.map((err, idx) => (
            <span
              key={`e-${idx}`}
              className="mist-cell-sub mist-tone-bad"
              style={{ color: 'var(--mist-bad-ink)' }}
            >
              {uiText(err)}
            </span>
          ))}
          {g.warnings.map((warn, idx) => (
            <span
              key={`w-${idx}`}
              className="mist-cell-sub mist-tone-warn"
              style={{ color: 'var(--mist-warn-ink)' }}
            >
              {uiText(warn)}
            </span>
          ))}
          {g.duplicatePoOrders.length > 0 && (
            <div className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }} data-duplicate-po-links>
              {g.duplicatePoOrders.map(existing => (
                <Button
                  key={existing.id}
                  size="sm"
                  variant="quiet"
                  iconRight={ExternalLink}
                  onClick={() => {
                    unsaved.release();
                    onClose();
                    go('orders/detail', existing.id, { section: existing.type });
                  }}
                >
                  {['draft', 'rejected'].includes(existing.status)
                    ? ui`打开已有草稿 ${existing.code}`
                    : ui`查看已有订单 ${existing.code}`}
                </Button>
              ))}
            </div>
          )}
          {g.hasMissingCustomer && canCreateCustomer && (
            <Button
              size="sm"
              variant="quiet"
              iconRight={ExternalLink}
              style={{ alignSelf: 'flex-start' }}
              onClick={() => {
                unsaved.release();
                onClose();
                go('crm');
              }}
            >
              {uiText('前往客户管理建档')}
            </Button>
          )}
        </div>
      ),
    },
  ];

  const rowColumns: Column<ParsedOrderRow>[] = [
    { key: 'row', header: uiText('行号'), width: '52px', render: r => <Mono>{r.rowNumber}</Mono> },
    { key: 'customer', header: uiText('客户'), width: '124px', preserveCell: true, render: r => displayCustomerName(r.customerName) },
    { key: 'po', header: uiText('PO号'), width: '104px', render: r => <Mono preserve>{r.poNumber || '—'}</Mono> },
    {
      key: 'item',
      header: uiText('品名 / 款号'),
      width: 'minmax(140px, 1.4fr)',
      render: r => (
        <div className="mist-col" style={{ gap: 2 }}>
          <span>{r.name || '—'}</span>
          <span className="mist-cell-sub">{r.style || '—'}</span>
        </div>
      ),
    },
    {
      key: 'qty',
      header: uiText('数量 / 单价'),
      width: '104px',
      align: 'right',
      render: r => (
        <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}>
          <span className="mist-num">{r.qty !== null ? `${r.qty} ${r.unit ? uiText(r.unit) : ''}`.trim() : '—'}</span>
          <span className="mist-cell-sub">{r.price !== null ? fmt(r.price, 2) : '—'}</span>
        </div>
      ),
    },
    {
      key: 'check',
      header: uiText('状态'),
      width: 'minmax(180px, 1.8fr)',
      render: r =>
        r.errors.length ? (
          <div className="mist-col" style={{ gap: 4 }}>
            <Pill tone="bad">{uiText('待修正')}</Pill>
            {r.errors.map((err, idx) => (
              <span
                key={`re-${idx}`}
                className="mist-cell-sub mist-tone-bad"
                style={{ color: 'var(--mist-bad-ink)' }}
              >
                {uiText(err)}
              </span>
            ))}
            {r.missingCustomer && canCreateCustomer && (
              <Button
                size="sm"
                variant="quiet"
                iconRight={ExternalLink}
                style={{ alignSelf: 'flex-start' }}
                onClick={() => {
                  unsaved.release();
                  onClose();
                  go('crm');
                }}
              >
                {uiText('前往客户管理建档')}
              </Button>
            )}
          </div>
        ) : r.warnings.length ? (
          <div className="mist-col" style={{ gap: 4 }}>
            {r.warnings.map((warn, idx) => (
              <span
                key={`rw-${idx}`}
                className="mist-cell-sub mist-tone-warn"
                style={{ color: 'var(--mist-warn-ink)' }}
              >
                {uiText(warn)}
              </span>
            ))}
          </div>
        ) : (
          <Pill tone="ok">{uiText('通过')}</Pill>
        ),
    },
  ];

  const resultColumns: Column<ImportExecutionRow>[] = [
    {
      key: 'po',
      header: uiText('PO / 客户'),
      width: 'minmax(170px, 1.5fr)',
      render: r => (
        <div className="mist-col" style={{ gap: 2 }}>
          <Mono preserve>{r.poNumber || '—'}</Mono>
          <span className="mist-cell-sub">{displayCustomerName(r.customerName)}</span>
        </div>
      ),
    },
    {
      key: 'lines',
      header: uiText('条目数'),
      width: '80px',
      align: 'right',
      render: r => <span className="mist-num">{r.lineCount}</span>,
    },
    {
      key: 'amount',
      header: uiText('金额'),
      width: '120px',
      align: 'right',
      render: r => (
        <span className="mist-num">
          {r.totalAmount !== null ? `${fmt(r.totalAmount, 2)} ${r.currency}` : '—'}
        </span>
      ),
    },
    {
      key: 'status',
      header: uiText('结果'),
      width: 'minmax(180px, 1.8fr)',
      render: r => (
        <div className="mist-col" style={{ gap: 4 }}>
          <Pill tone={r.status === 'success' ? 'ok' : r.status === 'skipped' ? 'warn' : 'bad'}>
            {uiText(r.status === 'success' ? '已创建草稿' : r.status === 'skipped' ? '已暂停' : '失败')}
          </Pill>
          {r.error && (
            <span className="mist-cell-sub mist-tone-bad" style={{ color: 'var(--mist-bad-ink)' }}>
              {uiText(r.error)}
            </span>
          )}
        </div>
      ),
    },
    {
      key: 'act',
      header: '',
      width: '220px',
      align: 'right',
      render: r =>
        r.orderId ? (
          <div className="mist-row" style={{ gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            <Button
              size="sm"
              variant="quiet"
              iconRight={ExternalLink}
              onClick={() => {
                onClose();
                go('orders/detail', r.orderId, { section: r.type });
              }}
            >
              {uiText('查看订单')}
            </Button>
            <Button
              size="sm"
              iconRight={ArrowRight}
              onClick={() => {
                onClose();
                go('orders/detail', r.orderId, { section: 'contract-submit' });
              }}
            >
              {uiText('补齐 PO 附件与提审')}
            </Button>
          </div>
        ) : null,
    },
  ];

  const okResultsCount = results ? results.filter(r => r.status === 'success').length : 0;
  const failResultsCount = results ? results.length - okResultsCount : 0;

  const footer = results ? (
    <>
      <Button variant="quiet" icon={RotateCcw} onClick={() => reset(true)}>
        {uiText('继续导入')}
      </Button>
      <span className="mist-spacer" />
      <Button variant="primary" onClick={onClose}>
        {uiText('完成')}
      </Button>
    </>
  ) : (
    <>
      <Button
        variant="quiet"
        icon={Download}
        disabled={importing}
        data-ai-guide="order-import.template"
        data-ai-guide-label={uiText('下载标准模板')}
        onClick={() =>
          void downloadOrderImportTemplate({ defaultType }).catch(err =>
            toast(err instanceof Error ? uiText(err.message) : uiText('模板下载失败'), 'bad'),
          )
        }
      >
        {uiText('下载标准模板')}
      </Button>
      <span className="mist-spacer" />
      <Button disabled={importing || parsing} onClick={requestClose}>
        {uiText('取消')}
      </Button>
      {(() => {
        const submitDisabledReason = !canWrite
          ? uiText('当前账号没有订单写权限')
          : workspace.pending || workspace.pendingCreate
            ? uiText('存在待核对的操作，请先核对结果')
            : workspace.saving
              ? uiText('正在保存，请稍候')
              : parsing
                ? uiText('正在解析表格，请稍候')
                : importing
                  ? uiText('正在导入订单，请稍候')
                  : !parsed || !parsed.validGroups.length
                    ? uiText('请先上传并解析有效的订单明细表')
                    : undefined;
        return (
          <Button
            variant="primary"
            icon={Upload}
            loading={importing}
            disabled={!canWrite || !parsed || !parsed.validGroups.length || importing || parsing || workspaceBlocked}
            title={submitDisabledReason}
            data-ai-guide="order-import.submit"
            data-ai-guide-label={uiText('开始导入')}
            data-ai-guide-disabled-reason={submitDisabledReason}
            onClick={() => void runImport()}
          >
            {parsed && parsed.validGroups.length > 0
              ? parsed.validGroups.length === 1
                ? uiText('生成 1 单草稿订单')
                : ui`生成 ${parsed.validGroups.length} 单草稿订单`
              : uiText('开始导入')}
          </Button>
        );
      })()}
    </>
  );

  return (
    <>
    <Dialog
      open={open}
      onClose={requestClose}
      title={uiText('批量导入订单')}
      width={960}
      footer={footer}
    >
      <div className="mist-col" style={{ gap: 12 }}>
        {!canWrite && (
          <Banner variant="notice" tone="neutral" title={uiText('只读')}>
            {uiText('当前账号没有订单写权限。')}
          </Banner>
        )}
        {(workspace.pending || workspace.pendingCreate) && !importing && (
          <Banner variant="notice" tone="warn" title={uiText('存在待核对的操作')}>
            {uiText('请先核对上一笔请求结果后再批量导入。')}
          </Banner>
        )}
        {readError && (
          <Banner
            tone="bad"
            title={uiText('表格无法解析')}
            actions={
              canAiChat && lastFile && !importing && !parsing ? (
                <Button
                  size="sm"
                  variant="ai"
                  icon={Sparkles}
                  data-order-import-xiaozhu
                  onClick={handoffToXiaozhu}
                >
                  {uiText('交给小竹 AI 解析此表格')}
                </Button>
              ) : undefined
            }
          >
            <span className="mist-col" style={{ gap: 6 }}>
              <span>{readError}</span>
              {failedDiagnostics && failedDiagnostics.detectedHeaderRow > 0 && (
                <span className="mist-col" style={{ gap: 4 }} data-order-import-diagnostics>
                  <span>{ui`探测表头第 ${failedDiagnostics.detectedHeaderRow} 行`}</span>
                  <span>
                    {uiText('已识别列')}：
                    {failedDiagnostics.mappedColumns.length > 0
                      ? failedDiagnostics.mappedColumns.map(c => `${c.rawHeader} → ${c.targetLabel}`).join(rowSep)
                      : uiText('无')}
                  </span>
                  {failedDiagnostics.unmappedColumns.length > 0 && (
                    <span>{uiText('未识别列')}：{failedDiagnostics.unmappedColumns.join(rowSep)}</span>
                  )}
                  {failedDiagnostics.missingRequired.length > 0 && (
                    <span>{uiText('缺失必需列')}：{failedDiagnostics.missingRequired.join(rowSep)}</span>
                  )}
                </span>
              )}
            </span>
          </Banner>
        )}
        {parsing && (
          <div className="mist-row" role="status" aria-live="polite" style={{ gap: 8 }} data-order-import-parsing>
            <span className="mist-muted">{uiText('正在解析表格…')}</span>
          </div>
        )}

        {showDefaultsBar && (
          <div
            className="mist-col"
            data-order-import-defaults
            style={{
              gap: 8,
              padding: '10px 12px',
              background: 'var(--mist-sunken)',
              borderRadius: 'var(--mist-r-md)',
            }}
          >
            <div className="mist-row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 'var(--mist-fw-medium)' }}>{uiText('本次导入默认补全')}</span>
              {activeDiagnostics && activeDiagnostics.detectedHeaderRow > 1 && (
                <Pill tone="neutral">{ui`探测表头第 ${activeDiagnostics.detectedHeaderRow} 行`}</Pill>
              )}
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: 8,
              }}
            >
              {showCustomerDefault && canReadCustomers && (
                <Field label={uiText('默认客户')} required={blockedOnlyByCustomer}>
                  <Select
                    aria-label={uiText('默认客户')}
                    value={defaults.customerId ?? ''}
                    disabled={importing || parsing}
                    options={[
                      { value: '', label: uiText('请选择客户') },
                      ...customerOptions,
                    ]}
                    onChange={e => updateDefault({ customerId: e.target.value })}
                  />
                </Field>
              )}
              {showSeasonDefault && (
                <Field label={uiText('默认季节')}>
                  <TextInput
                    aria-label={uiText('默认季节')}
                    placeholder="AW26"
                    value={defaults.season ?? ''}
                    disabled={importing || parsing}
                    onChange={e => updateDefault({ season: e.target.value })}
                  />
                </Field>
              )}
              {showDueDefault && (
                <Field label={uiText('默认交期')} error={defaultDueInvalid ? uiText('默认交期无效') : undefined}>
                  <TextInput
                    aria-label={uiText('默认交期')}
                    type="date"
                    value={defaults.due ?? ''}
                    disabled={importing || parsing}
                    onChange={e => updateDefault({ due: e.target.value })}
                  />
                </Field>
              )}
              {showPoDefault && (
                <Field label={uiText('默认 PO 号')}>
                  <TextInput
                    aria-label={uiText('默认 PO 号')}
                    placeholder="PO-2026-001"
                    value={defaults.poNumber ?? ''}
                    disabled={importing || parsing}
                    onChange={e => updateDefault({ poNumber: e.target.value })}
                  />
                </Field>
              )}
            </div>
          </div>
        )}

        {workbook && workbook.sheetNames.length >= 2 && !parsed && !results && (
          <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }} data-order-import-sheet-picker>
            <Mono preserve style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{fileName}</Mono>
            <span className="mist-cell-sub">{uiText('工作表')}</span>
            <div style={{ minWidth: 160 }}>
              <Select
                aria-label={uiText('切换工作表')}
                value={activeSheet}
                disabled={importing || parsing}
                options={workbook.sheetNames.map(name => ({ value: name, label: name, preserveLabel: true }))}
                onChange={e => handleSheetChange(e.target.value)}
              />
            </div>
            <span className="mist-spacer" />
            <Button size="sm" variant="quiet" icon={RotateCcw} disabled={importing} onClick={() => reset()}>
              {uiText('重新选择文件')}
            </Button>
          </div>
        )}

        {!results && !parsed && (
          <div data-ai-guide="order-import.upload" data-ai-guide-label={uiText('上传订单明细表')} data-ai-guide-kind="input">
            <UploadZone
              key={pickerKey}
              disabled={importing || parsing || !canWrite}
              title={uiText('选择或拖入 .xlsx / .xls / .csv 订单明细表')}
              accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
              multiple={false}
              onFiles={files => { if (!importing && !parsing && canWrite) void handleFiles(files); }}
            />
          </div>
        )}

        {progress && (
          <div className="mist-col" style={{ gap: 6 }} data-import-progress>
            <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <span>{ui`正在生成草稿 ${progress.current} / ${progress.total}`}</span>
              <span className="mist-muted" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{progress.label}</span>
            </div>
            <div
              role="progressbar"
              aria-label={uiText('订单导入进度')}
              aria-valuenow={progress.current}
              aria-valuemin={0}
              aria-valuemax={progress.total}
              style={{
                width: '100%',
                height: 6,
                background: 'var(--mist-sunken)',
                borderRadius: 'var(--mist-r-pill)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  width: `${Math.round((progress.current / Math.max(1, progress.total)) * 100)}%`,
                  height: '100%',
                  background: 'var(--mist-accent)',
                  transition: 'width 160ms ease',
                }}
              />
            </div>
          </div>
        )}

        {parsed && !results && (
          <>
            <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <Mono preserve style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{fileName}</Mono>
              {workbook && workbook.sheetNames.length >= 2 && (
                <div className="mist-row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }} data-order-import-sheet-picker>
                  <span className="mist-cell-sub">{uiText('工作表')}</span>
                  <div style={{ minWidth: 148 }}>
                    <Select
                      aria-label={uiText('切换工作表')}
                      value={activeSheet}
                      disabled={importing || parsing}
                      options={workbook.sheetNames.map(name => ({ value: name, label: name, preserveLabel: true }))}
                      onChange={e => handleSheetChange(e.target.value)}
                    />
                  </div>
                </div>
              )}
              <Pill tone="ok">{ui`可导入 ${parsed.validGroups.length} 单`}</Pill>
              {parsed.invalidGroups.length > 0 && (
                <Pill tone="bad">{ui`待修正 ${parsed.invalidGroups.length} 单`}</Pill>
              )}
              {duplicatePoCount > 0 && (
                <Pill tone="warn">
                  {duplicatePoCount === 1 ? uiText('重复 PO 提醒 1 单') : ui`重复 PO 提醒 ${duplicatePoCount} 单`}
                </Pill>
              )}
              {parsed.skippedSummaryRows > 0 && (
                <Pill tone="neutral">{ui`已自动跳过 ${parsed.skippedSummaryRows} 行合计/小计行`}</Pill>
              )}
              <span className="mist-spacer" />
              {canAiChat && lastFile && (
                <Button
                  size="sm"
                  variant="ai"
                  icon={Sparkles}
                  disabled={importing}
                  data-order-import-xiaozhu
                  onClick={handoffToXiaozhu}
                >
                  {uiText('交给小竹 AI 解析此表格')}
                </Button>
              )}
              <Button size="sm" variant="quiet" icon={RotateCcw} disabled={importing} onClick={() => reset()}>
                {uiText('重新选择文件')}
              </Button>
            </div>

            {parsed.diagnostics.warnings.length > 0 && (
              <Banner variant="notice" tone="warn" title={uiText('表头匹配提醒')}>
                <span className="mist-col" style={{ gap: 4 }}>
                  {parsed.diagnostics.warnings.map((w, idx) => (
                    <span key={idx}>{w}</span>
                  ))}
                </span>
              </Banner>
            )}

            {parsed.invalidGroups.length > 0 && parsed.validGroups.length > 0 && (
              <Banner variant="notice" tone="warn" title={uiText('部分订单含校验错误')} preserveText>
                {parsed.invalidGroups.length === 1 && parsed.validGroups.length === 1
                  ? uiText('导入时将自动跳过 1 单待修正记录，仅生成 1 单有效草稿。')
                  : parsed.invalidGroups.length === 1
                    ? ui`导入时将自动跳过 1 单待修正记录，仅生成 ${parsed.validGroups.length} 单有效草稿。`
                    : parsed.validGroups.length === 1
                      ? ui`导入时将自动跳过 ${parsed.invalidGroups.length} 单待修正记录，仅生成 1 单有效草稿。`
                      : ui`导入时将自动跳过 ${parsed.invalidGroups.length} 单待修正记录，仅生成 ${parsed.validGroups.length} 单有效草稿。`}
              </Banner>
            )}

            <Tabs<'orders' | 'rows'>
              value={viewTab}
              onChange={setViewTab}
              options={[
                { value: 'orders', label: uiText('按订单预览'), count: parsed.groups.length },
                { value: 'rows', label: uiText('逐行明细'), count: parsed.rows.length },
              ]}
            />

            <div data-order-import-preview className="order-import-scroll">
              {viewTab === 'orders' ? (
                <DataTable
                  ariaLabel={uiText('待导入订单预览')}
                  density="compact"
                  minWidth={820}
                  columns={orderColumns}
                  rows={parsed.groups}
                  rowKey={g => g.groupKey}
                  empty={<EmptyState compact title={uiText('没有待导入订单')} />}
                />
              ) : (
                <DataTable
                  ariaLabel={uiText('逐行校验明细')}
                  density="compact"
                  minWidth={760}
                  columns={rowColumns}
                  rows={parsed.rows}
                  rowKey={r => String(r.rowNumber)}
                  empty={<EmptyState compact title={uiText('没有明细行')} />}
                />
              )}
            </div>
          </>
        )}

        {results && (
          <>
            <Banner
              variant="status"
              tone={failResultsCount === 0 ? 'ok' : okResultsCount > 0 ? 'warn' : 'bad'}
              preserveTitle
              title={
                failResultsCount === 0
                  ? okResultsCount === 1
                    ? uiText('全部导入完成（1 单草稿）')
                    : ui`全部导入完成（${okResultsCount} 单草稿）`
                  : ui`导入完成：成功 ${okResultsCount} 单，失败 ${failResultsCount} 单`
              }
            >
              {okResultsCount > 0
                ? uiText('草稿订单尚未生效，请补齐客户 PO 附件与合同条款后提交主单审批。')
                : undefined}
            </Banner>
            <div className="order-import-scroll">
              <DataTable
                ariaLabel={uiText('批量导入结果')}
                density="compact"
                minWidth={780}
                columns={resultColumns}
                rows={results}
                rowKey={r => r.groupKey}
                empty={<EmptyState compact title={uiText('无导入结果')} />}
              />
            </div>
          </>
        )}
      </div>
    </Dialog>
    {unsaved.dialog}
    </>
  );
}
