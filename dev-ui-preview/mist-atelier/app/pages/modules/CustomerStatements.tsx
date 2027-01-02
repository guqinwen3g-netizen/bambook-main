import { uiText, ui, interfaceLocale, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import {businessNow} from '../../runtime/businessClock';
/** 客户对账单：按客户生成截至今天的未结项对账单（服务端渲染归档，SOA 编号只追加），下载 / 打开原件。不记录发送状态。 */
import React from 'react';
import { Download, ExternalLink, FileText } from 'lucide-react';
import { Button, Card, CardHeader, Mono, Pill, Select, useToast } from '../../../../../components/mist';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import { platformBusinessDate } from '../../../../../server/src/shared/mistPlatform';
import { customerHasStatementItems, customerStatementBlocker, isFundingProjectionError, readCustomerStatements } from '../../../../../server/src/shared/mistCustomerStatement';
import { businessWhen } from './pageKit';
import { useMistWorkspace } from '../../runtime/workspace';
import { requestMistAuthRecheck, useMistSession } from '../../runtime/auth';
import { withRequestDeadline } from '../../runtime/requestDeadline';
import { getAuthHeaders } from '../../../../../services/authHeaders';
import { PreviewButton } from '../../runtime/files';
import { usePdfPreviewPrint } from '../../runtime/pdfPreviewPrint';
import { useRevisionLock, validRevision } from './useRevisionLock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

/** 截至今天可出对账单的客户（有未结应收或同名待核销到账；受限范围账号仅列出可完整维护客户）。 */
export function statementCustomers(state: MistState | null, today: string, manageableCustomerIds?: string[]) {
  const scopeSet = Array.isArray(manageableCustomerIds) ? new Set(manageableCustomerIds) : null;
  return state ? state.customers.filter(c => {
    if (scopeSet && !scopeSet.has(c.id)) return false;
    try {
      return customerHasStatementItems(state, c.id, today);
    } catch {
      return true;
    }
  }) : [];
}

function safeStatementBlocker(state: MistState, customerId: string, today: string): string | null {
  try {
    return customerStatementBlocker(state, customerId, today);
  } catch (error) {
    if (isFundingProjectionError(error)) {
      return error instanceof Error ? error.message : '到账资金归属与核销不一致，不能计算客户余额';
    }
    return error instanceof Error && error.message.trim() ? error.message : '数据待核对';
  }
}

function formatStatementAmount(value: string | number): string {
  if (typeof value === 'string' && !value.trim()) return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const normalized = n === 0 ? 0 : n;
  return normalized.toLocaleString(interfaceLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}


export function CustomerStatementCard({ customerId }: { customerId?: string }) {
  useInterfaceLanguage();
  const w = useMistWorkspace(), session = useMistSession(), toast = useToast(), state = w.state;
  const manageableCustomerIds = w.workspace?.access?.manageableCustomerIds;
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const hiddenStatementTokens = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskStatementName = React.useCallback(
    (raw: string) => (raw && hiddenStatementTokens.length ? replaceHiddenCounterpartyNames(raw, hiddenStatementTokens, uiText('已隐藏')) : raw),
    [hiddenStatementTokens],
  );
  const today = platformBusinessDate(businessNow()), customers = canReadCustomers ? statementCustomers(state, today, manageableCustomerIds) : [];
  const [picked, setPicked] = React.useState(customerId || ''), [busy, setBusy] = React.useState(false);
  const [visibleCount, setVisibleCount] = React.useState(8);
  const statementScopeKey = `${session.sessionKey}:${w.workspace?.id || ''}:${canReadCustomers ? '1' : '0'}`;
  const lockScopeKey = `${session.sessionKey ?? session.user?.id ?? ''}\0${w.workspace?.id ?? ''}\0${customerId ?? ''}\0${canReadCustomers ? '1' : '0'}`;
  const canReadCustomersRef = React.useRef(canReadCustomers);
  const statementScopeRef = React.useRef(statementScopeKey);
  const liveWorkRef = React.useRef(w);
  const liveRef = React.useRef(true);
  const generatingRef = React.useRef(false);
  const opEpochRef = React.useRef(0);
  const openAbortRef = React.useRef<Set<AbortController>>(new Set());
  const openingFilesRef = React.useRef<Set<string>>(new Set());
  const abortPendingOpens = React.useCallback(() => {
    for (const controller of openAbortRef.current) controller.abort();
    openAbortRef.current.clear();
    openingFilesRef.current.clear();
  }, []);
  React.useLayoutEffect(() => {
    canReadCustomersRef.current = canReadCustomers;
    statementScopeRef.current = statementScopeKey;
    liveWorkRef.current = w;
  }, [canReadCustomers, statementScopeKey, w]);
  React.useEffect(() => { liveRef.current = true; return () => { liveRef.current = false; opEpochRef.current++; generatingRef.current = false; abortPendingOpens(); }; }, [abortPendingOpens]);
  const lock = useRevisionLock(lockScopeKey, validRevision(w.workspace?.revision), () => {
    opEpochRef.current += 1;
    generatingRef.current = false;
    abortPendingOpens();
    setBusy(false);
  }, w.getLiveRevision);
  const pdfPreview = usePdfPreviewPrint(statementScopeKey);
  React.useEffect(() => { if (!canReadCustomers) abortPendingOpens(); }, [canReadCustomers, abortPendingOpens]);
  React.useEffect(() => { if (customerId) setPicked(customerId); }, [customerId]);
  React.useEffect(() => { setVisibleCount(8); }, [customerId, w.workspace?.id, session.user?.id]);
  const target = !canReadCustomers ? '' : (customerId || (picked && customers.some(c => c.id === picked) ? picked : customers[0]?.id || ''));
  const canWrite = session.hasPermission('invoices:write' as never);
  const isBusy = busy || w.saving || !!w.pending || !!w.pendingCreate;
  const targetOutOfScope = Boolean(target && Array.isArray(manageableCustomerIds) && !manageableCustomerIds.includes(target));
  const blocker = !state ? '公司未加载' : !canWrite ? '生成对账单需要应收写权限（财务）' : !canReadCustomers ? '生成对账单需要客户读权' : !target ? '没有未结应收或待核销到账的客户' : targetOutOfScope ? '对账单包含当前范围外的业务，请由财务生成' : safeStatementBlocker(state, target, today);
  const history = canReadCustomers ? readCustomerStatements(state || {}).filter(r => !customerId || r.customerId === customerId).sort((a, b) => b.generatedAt.localeCompare(a.generatedAt) || b.seq - a.seq) : [];
  const partialHistory = canReadCustomers ? (state?.partialStatements ?? []).filter(r => !customerId || r.customerId === customerId).sort((a, b) => b.asOf.localeCompare(a.asOf) || b.statementNo.localeCompare(a.statementNo, undefined, { numeric: true })) : [];
  const records = history.slice(0, visibleCount), partials = partialHistory.slice(0, visibleCount);
  const hasMore = history.length > visibleCount || partialHistory.length > visibleCount;
  const nameOf = (id: string) => canReadCustomers ? (state?.customers.find(c => c.id === id)?.name || id) : uiText('已隐藏');
  const fileOf = (id: string) => state?.files.find(f => f.id === id);
  const generate = async () => {
    if (generatingRef.current || isBusy || blocker) return;
    const snap = lock.capture();
    const token = ++opEpochRef.current;
    const targetId = target;
    const targetName = nameOf(targetId);
    generatingRef.current = true;
    setBusy(true);
    try {
      const cmd = { type: 'finance.statement.generate', payload: { customerId: targetId } } as never;
      const runFn = liveWorkRef.current.run;
      const receipt = snap.expectedRevision !== undefined
        ? await runFn(cmd, { expectedRevision: snap.expectedRevision })
        : await runFn(cmd);
      if (lock.isCurrent(snap.scope, snap.epoch) && opEpochRef.current === token) {
        lock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
        toast(canReadCustomersRef.current ? ui`${targetName} 对账单已生成` : uiText('对账单已生成'));
      }
    } catch (cause) {
      if (lock.isCurrent(snap.scope, snap.epoch) && opEpochRef.current === token) {
        lock.refreshOnConflict(snap, cause);
        toast(uiText(cause instanceof Error ? cause.message : '对账单尚未生成'));
      }
    } finally {
      if (lock.isCurrent(snap.scope, snap.epoch) && opEpochRef.current === token) {
        generatingRef.current = false;
        setBusy(false);
      }
    }
  };
  const download = (fileId: string) => { if (!canReadCustomers) return; const f = fileOf(fileId); if (!f) { toast(uiText('对账单文件不可用或无权读取')); return; } void w.downloadFile({ ...f, name: maskStatementName(f.name) }).catch(cause => toast(uiText(cause instanceof Error ? cause.message : '对账单下载失败'))); };
  /** 打开归档原件：新窗口预览打印；弹窗受限或桌面端自动回退应用内 PDF 预览与打印。 */
  const open = (fileId: string) => {
    if (!canReadCustomers) return;
    const f = fileOf(fileId); if (!f) { toast(uiText('对账单文件不可用或无权读取')); return; }
    if (openingFilesRef.current.has(fileId)) return;
    const boundScope = statementScopeRef.current;
    const controller = new AbortController();
    openAbortRef.current.add(controller);
    openingFilesRef.current.add(fileId);
    const safeFileName = maskStatementName(f.name || '');
    void pdfPreview.open({
      title: safeFileName || uiText('客户对账单'),
      filename: safeFileName || 'customer-statement.pdf',
      isCurrent: () => liveRef.current && statementScopeRef.current === boundScope,
      loadBlob: async () => {
        if (typeof w.readFile === 'function') {
          const blob = await w.readFile(f, { signal: controller.signal });
          return blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
        }
        return await withRequestDeadline(controller, 60_000, uiText('对账单文件读取超时，请重试'), async signal => {
          const response = await fetch(w.fileUrl(f), { headers: getAuthHeaders(), credentials: 'include', signal });
          if (response.status === 401 && !signal.aborted && !controller.signal.aborted) requestMistAuthRecheck();
          if (!response.ok) throw new Error(uiText('对账单文件读取失败'));
          return new Blob([await response.arrayBuffer()], { type: 'application/pdf' });
        });
      },
    }).catch(cause => {
      if (liveRef.current && statementScopeRef.current === boundScope) {
        if (!controller.signal.aborted || (cause instanceof Error && cause.message === uiText('对账单文件读取超时，请重试'))) {
          toast(uiText(cause instanceof Error ? cause.message : '对账单打开失败'));
        }
      }
    }).finally(() => {
      openAbortRef.current.delete(controller);
      openingFilesRef.current.delete(fileId);
    });
  };
  return <Card id="mist-customer-statements">
    <CardHeader title={uiText("客户对账单")} sub={ui`截至 ${today}`} tools={<div className="mist-row" style={{ gap: 8 }}>
      {!customerId && <Select aria-label={uiText("对账客户")} value={target} disabled={isBusy || !canReadCustomers || !customers.length} onChange={e => setPicked(e.target.value)} options={customers.length ? customers.map(c => ({ value: c.id, label: c.name, preserveLabel: true })) : [{ value: '', label: '暂无可对账客户' }]} />}
      <Button size="sm" icon={FileText} disabled={isBusy || !!blocker} title={uiText(blocker || undefined)} data-ai-sensitive="true" onClick={() => void generate()}>{uiText("生成对账单")}</Button></div>} />
    {blocker && canWrite && <div style={{ padding: '0 22px 8px' }}><span className="mist-note">{uiText(blocker)}</span></div>}
    <div role="list" aria-label={uiText("已生成的客户对账单")} style={{ padding: '0 22px 14px' }}>
      {records.map(r => <div key={r.id} role="listitem" className="mist-row" data-statement={r.statementNo} style={{ gap: 8, flexWrap: 'wrap', padding: '8px 0' }}>
        <Mono>{r.statementNo}</Mono>
        <span className="mist-col" style={{ gap: 0, minWidth: 0 }}><span>{nameOf(r.customerId)}</span><small className="mist-muted">{uiText("截至 ")}{r.asOf} · {r.generatedBy} · {businessWhen(r.generatedAt)}</small></span>
        {r.totals.map(t => <Pill key={t.currency} tone="neutral">{uiText("净欠 ")}{formatStatementAmount(t.net)} {t.currency}</Pill>)}
        <span className="mist-spacer" />
        {canReadCustomers && <PreviewButton file={fileOf(r.fileId)} formatName={maskStatementName} disabled={isBusy} />}
        {canReadCustomers && <Button size="sm" variant="quiet" icon={Download} disabled={isBusy} onClick={() => download(r.fileId)}>{uiText("下载")}</Button>}
        {canReadCustomers && <Button size="sm" variant="quiet" icon={ExternalLink} disabled={isBusy} onClick={() => open(r.fileId)}>{uiText("打开")}</Button>}
      </div>)}
      {partials.map(r => <div key={r.id} role="listitem" className="mist-col" data-statement={r.statementNo} style={{ gap: 8, padding: '8px 0' }}><div className="mist-row"><Mono>{r.statementNo}</Mono><span>{nameOf(r.customerId)} · {uiText("部分可见")}</span><span className="mist-spacer"/><span>{uiText('另含其他范围业务')}</span></div>{r.sections.flatMap(section => section.lines.map(line => <div className="mist-row" key={section.currency + ':' + line.invoiceId}><Mono>{line.code}</Mono><span className="mist-spacer"/><span>{formatStatementAmount(line.open)} {section.currency}</span></div>))}</div>)}
      {!canReadCustomers ? <span className="mist-note">{uiText("需要客户读权后查看对账单")}</span> : !records.length && !partials.length && <span className="mist-note">{uiText("尚未生成")}</span>}
    </div>
    {(history.length > 8 || partialHistory.length > 8) && <div style={{ padding: '0 22px 14px' }}><Button size="sm" variant="quiet" disabled={isBusy} onClick={() => setVisibleCount(count => hasMore ? count + 8 : 8)}>{uiText(hasMore ? "更多记录" : "收起记录")}</Button></div>}
    {pdfPreview.dialog}
  </Card>;
}
