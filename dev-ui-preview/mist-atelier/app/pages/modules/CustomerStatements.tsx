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
import { useMistSession } from '../../runtime/auth';
import { getAuthHeaders } from '../../../../../services/authHeaders';
import { PreviewButton } from '../../runtime/files';
import { usePdfPreviewPrint } from '../../runtime/pdfPreviewPrint';

/** 截至今天可出对账单的客户（有未结应收或同名待核销到账）。 */
export function statementCustomers(state: MistState | null, today: string) {
  return state ? state.customers.filter(c => customerHasStatementItems(state, c.id, today)) : [];
}

function safeStatementBlocker(state: MistState, customerId: string, today: string): string | null {
  try {
    return customerStatementBlocker(state, customerId, today);
  } catch (error) {
    if (isFundingProjectionError(error)) {
      return error instanceof Error ? error.message : '到账资金归属与核销不一致，不能计算客户余额';
    }
    throw error;
  }
}

function formatStatementAmount(value: string | number): string {
  if (typeof value === 'string' && !value.trim()) return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const normalized = n === 0 ? 0 : n;
  return normalized.toLocaleString(interfaceLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
type LockSnapshot = { scope: string; epoch: number; expectedRevision: number | undefined };
function useRevisionLock(scopeKey: string, renderedRevision: number | undefined, onScopeChange?: () => void) {
  const [, bump] = React.useState(0);
  const mountedRef = React.useRef(true);
  const activeScopeRef = React.useRef(scopeKey);
  const prevScopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const onScopeChangeRef = React.useRef(onScopeChange);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  React.useLayoutEffect(() => {
    onScopeChangeRef.current = onScopeChange;
  });
  React.useLayoutEffect(() => {
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      activeScopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      renderedRevisionRef.current = renderedRevision;
      onScopeChangeRef.current?.();
      return;
    }
    renderedRevisionRef.current = renderedRevision;
    if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
  }, [scopeKey, renderedRevision]);
  const isCurrent = (boundScope: string, capturedEpoch: number) =>
    mountedRef.current && activeScopeRef.current === boundScope && scopeEpochRef.current === capturedEpoch;
  const resolveRevision = (liveInput: number | undefined): number | undefined => {
    const live = validRevision(liveInput);
    const consumed = consumedRevisionRef.current;
    const activeConsumed = consumed !== undefined && live !== undefined && live > consumed ? undefined : consumed;
    const ack = ackRevisionRef.current;
    const candidate = live !== undefined && ack !== undefined ? Math.max(live, ack) : (ack ?? live);
    if (activeConsumed !== undefined && candidate !== undefined && candidate <= activeConsumed) return undefined;
    return candidate;
  };
  const capture = (): LockSnapshot => ({
    scope: activeScopeRef.current,
    epoch: scopeEpochRef.current,
    expectedRevision: resolveRevision(renderedRevisionRef.current),
  });
  const recordReceipt = (sentRevision: number | undefined, receipt: unknown, boundScope: string, capturedEpoch: number) => {
    if (!isCurrent(boundScope, capturedEpoch)) return;
    const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
    let changed = false;
    if (nextRev !== undefined) {
      const prevAck = ackRevisionRef.current;
      const effective = prevAck !== undefined && prevAck > nextRev ? prevAck : nextRev;
      if (ackRevisionRef.current !== effective) { ackRevisionRef.current = effective; changed = true; }
      if (consumedRevisionRef.current !== undefined && effective > consumedRevisionRef.current) { consumedRevisionRef.current = undefined; changed = true; }
    } else if (sentRevision !== undefined) {
      const nextConsumed = consumedRevisionRef.current !== undefined ? Math.max(consumedRevisionRef.current, sentRevision) : sentRevision;
      if (consumedRevisionRef.current !== nextConsumed) { consumedRevisionRef.current = nextConsumed; changed = true; }
      if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= nextConsumed) { ackRevisionRef.current = undefined; changed = true; }
    }
    if (changed) bump(n => n + 1);
  };
  return { isCurrent, capture, recordReceipt };
}

export function CustomerStatementCard({ customerId }: { customerId?: string }) {
  useInterfaceLanguage();
  const w = useMistWorkspace(), session = useMistSession(), toast = useToast(), state = w.state;
  const today = platformBusinessDate(businessNow()), customers = statementCustomers(state, today);
  const [picked, setPicked] = React.useState(customerId || ''), [busy, setBusy] = React.useState(false);
  const [visibleCount, setVisibleCount] = React.useState(8);
  const statementScopeKey = `${session.sessionKey}:${w.workspace?.id || ''}`;
  const lockScopeKey = `${session.sessionKey ?? session.user?.id ?? ''}\0${w.workspace?.id ?? ''}\0${customerId ?? ''}`;
  const statementScopeRef = React.useRef(statementScopeKey);
  const liveWorkRef = React.useRef(w);
  const liveRef = React.useRef(true);
  const generatingRef = React.useRef(false);
  const opEpochRef = React.useRef(0);
  React.useLayoutEffect(() => {
    statementScopeRef.current = statementScopeKey;
    liveWorkRef.current = w;
  }, [statementScopeKey, w]);
  React.useEffect(() => { liveRef.current = true; return () => { liveRef.current = false; opEpochRef.current++; generatingRef.current = false; }; }, []);
  const lock = useRevisionLock(lockScopeKey, validRevision(w.workspace?.revision), () => {
    opEpochRef.current += 1;
    generatingRef.current = false;
    setBusy(false);
  });
  const pdfPreview = usePdfPreviewPrint(statementScopeKey);
  React.useEffect(() => { if (customerId) setPicked(customerId); }, [customerId]);
  React.useEffect(() => { setVisibleCount(8); }, [customerId, w.workspace?.id, session.user?.id]);
  const target = customerId || (picked && customers.some(c => c.id === picked) ? picked : customers[0]?.id || '');
  const canWrite = session.hasPermission('invoices:write' as never);
  const isBusy = busy || w.saving || !!w.pending;
  const blocker = !state ? '公司未加载' : !canWrite ? '生成对账单需要应收写权限（财务）' : !target ? '没有未结应收或待核销到账的客户' : safeStatementBlocker(state, target, today);
  const history = readCustomerStatements(state || {}).filter(r => !customerId || r.customerId === customerId).sort((a, b) => b.generatedAt.localeCompare(a.generatedAt) || b.seq - a.seq);
  const partialHistory = (state?.partialStatements ?? []).filter(r => !customerId || r.customerId === customerId).sort((a, b) => b.asOf.localeCompare(a.asOf) || b.statementNo.localeCompare(a.statementNo, undefined, { numeric: true }));
  const records = history.slice(0, visibleCount), partials = partialHistory.slice(0, visibleCount);
  const hasMore = history.length > visibleCount || partialHistory.length > visibleCount;
  const nameOf = (id: string) => state?.customers.find(c => c.id === id)?.name || id;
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
        toast(ui`${targetName} 对账单已生成`);
      }
    } catch (cause) {
      if (lock.isCurrent(snap.scope, snap.epoch) && opEpochRef.current === token) {
        toast(uiText(cause instanceof Error ? cause.message : '对账单尚未生成'));
      }
    } finally {
      if (lock.isCurrent(snap.scope, snap.epoch) && opEpochRef.current === token) {
        generatingRef.current = false;
        setBusy(false);
      }
    }
  };
  const download = (fileId: string) => { const f = fileOf(fileId); if (!f) { toast(uiText('对账单文件不可用或无权读取')); return; } void w.downloadFile(f).catch(cause => toast(uiText(cause instanceof Error ? cause.message : '对账单下载失败'))); };
  /** 打开归档原件：新窗口预览打印；弹窗受限或桌面端自动回退应用内 PDF 预览与打印。 */
  const open = (fileId: string) => {
    const f = fileOf(fileId); if (!f) { toast(uiText('对账单文件不可用或无权读取')); return; }
    const boundScope = statementScopeRef.current;
    void pdfPreview.open({
      title: f.name || uiText('客户对账单'),
      filename: f.name || 'customer-statement.pdf',
      isCurrent: () => liveRef.current && statementScopeRef.current === boundScope,
      loadBlob: async () => {
        const response = await fetch(w.fileUrl(f), { headers: getAuthHeaders(), credentials: 'include' });
        if (!response.ok) throw new Error(uiText('对账单文件读取失败'));
        return new Blob([await response.arrayBuffer()], { type: 'application/pdf' });
      },
    }).catch(cause => {
      if (liveRef.current && statementScopeRef.current === boundScope) {
        toast(uiText(cause instanceof Error ? cause.message : '对账单打开失败'));
      }
    });
  };
  return <Card id="mist-customer-statements">
    <CardHeader title={uiText("客户对账单")} sub={ui`截至 ${today}`} tools={<div className="mist-row" style={{ gap: 8 }}>
      {!customerId && <Select aria-label={uiText("对账客户")} value={target} disabled={isBusy || !customers.length} onChange={e => setPicked(e.target.value)} options={customers.length ? customers.map(c => ({ value: c.id, label: c.name })) : [{ value: '', label: '暂无可对账客户' }]} />}
      <Button size="sm" icon={FileText} disabled={isBusy || !!blocker} title={uiText(blocker || undefined)} onClick={() => void generate()}>{uiText("生成对账单")}</Button></div>} />
    {blocker && canWrite && <div style={{ padding: '0 22px 8px' }}><span className="mist-note">{uiText(blocker)}</span></div>}
    <div role="list" aria-label={uiText("已生成的客户对账单")} style={{ padding: '0 22px 14px' }}>
      {records.map(r => <div key={r.id} role="listitem" className="mist-row" data-statement={r.statementNo} style={{ gap: 8, flexWrap: 'wrap', padding: '8px 0' }}>
        <Mono>{r.statementNo}</Mono>
        <span className="mist-col" style={{ gap: 0, minWidth: 0 }}><span>{nameOf(r.customerId)}</span><small className="mist-muted">{uiText("截至 ")}{r.asOf} · {r.generatedBy} · {businessWhen(r.generatedAt)}</small></span>
        {r.totals.map(t => <Pill key={t.currency} tone="neutral">{uiText("净欠 ")}{formatStatementAmount(t.net)} {t.currency}</Pill>)}
        <span className="mist-spacer" />
        <PreviewButton file={fileOf(r.fileId)} disabled={isBusy} />
        <Button size="sm" variant="quiet" icon={Download} disabled={isBusy} onClick={() => download(r.fileId)}>{uiText("下载")}</Button>
        <Button size="sm" variant="quiet" icon={ExternalLink} disabled={isBusy} onClick={() => open(r.fileId)}>{uiText("打开")}</Button>
      </div>)}
      {partials.map(r => <div key={r.id} role="listitem" className="mist-col" data-statement={r.statementNo} style={{ gap: 8, padding: '8px 0' }}><div className="mist-row"><Mono>{r.statementNo}</Mono><span>{nameOf(r.customerId)} · {uiText("部分可见")}</span><span className="mist-spacer"/><span>{uiText('另含其他范围业务')}</span></div>{r.sections.flatMap(section => section.lines.map(line => <div className="mist-row" key={section.currency + ':' + line.invoiceId}><Mono>{line.code}</Mono><span className="mist-spacer"/><span>{formatStatementAmount(line.open)} {section.currency}</span></div>))}</div>)}
      {!records.length && !partials.length && <span className="mist-note">{uiText("尚未生成")}</span>}
    </div>
    {(history.length > 8 || partialHistory.length > 8) && <div style={{ padding: '0 22px 14px' }}><Button size="sm" variant="quiet" disabled={isBusy} onClick={() => setVisibleCount(count => hasMore ? count + 8 : 8)}>{uiText(hasMore ? "更多记录" : "收起记录")}</Button></div>}
    {pdfPreview.dialog}
  </Card>;
}
