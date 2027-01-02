/** 小竹对话：请求、办理过程、结果、追问和待确认事项都在同一条对话里，不用离开页面。 */
import React from 'react';
import { ChevronRight, Copy, Download, Eye, FileText, RotateCcw, Zap, ShieldCheck, Search, PenLine, HelpCircle, Clock, Check, Square, Link2, Mic, Play } from 'lucide-react';
import { AIBadge, AssistantEyes, Button, Icon, IconButton, Pill, type Tone } from '../../../../../components/mist';
import type { AgentTaskTrailItem, AgentTaskView } from '../../../../../server/src/shared/mistAgentTasks';
import type { TaskAttachment } from '../../../../../server/src/shared/mistTaskAttachments';
import { agentProposalRisk, AGENT_RISK_LABEL, type AgentProposal } from '../../../../../server/src/shared/mistAgentProposals';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import { ui, uiText, interfaceLocale } from '../../../../../services/interfaceLanguage';
import { COWORK_ACTIVE, splitRequest, type TaskControlState } from '../../runtime/xiaozhuCowork';
import type { RecordRef } from '../../runtime/xiaozhuRecords';
import { commandRequiresSignature } from '../../runtime/signatureRules';
import { useOptionalMistWorkspace } from '../../runtime/workspace';
import { useOptionalMistSession } from '../../runtime/auth';
import { canOpenMistView } from '../../routeAccess';
import { isBatchConfirmableDraftProposal, mailProposalDetails } from '../AgentProposalDialog';
import { formatProposalDisplay } from '../../runtime/agentProposalDisplay';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
import { XiaozhuMarkdown } from './XiaozhuMarkdown';
import { useTypewriterText } from '../../runtime/useTypewriterText';
import { useImeEnterGuard } from './useImeEnterGuard';

export function XiaozhuResultMarkdown({
  text, active, animate, index, onOpen, attachments, onOpenAttachment,
}: {
  text: string;
  active: boolean;
  animate: boolean;
  index: RecordRef[];
  onOpen: (view: string, id: string, target?: import('../../nav').RouteTarget) => void;
  attachments?: readonly TaskAttachment[];
  onOpenAttachment?: (file: TaskAttachment) => void;
}) {
  const { displayed, typing } = useTypewriterText(text, { animate, streaming: active });
  return <XiaozhuMarkdown text={displayed} index={index} onOpen={onOpen} attachments={attachments} onOpenAttachment={onOpenAttachment} streaming={typing} />;
}

const STATE: Record<AgentTaskView['state'], [string, Tone]> = { queued: ['待执行', 'accent'], running: ['办理中', 'accent'], waiting_time: ['等待继续', 'neutral'], waiting_condition: ['等待资料变化', 'neutral'], waiting_human: ['待我确认', 'warn'], paused: ['已暂停', 'neutral'], succeeded: ['已完成', 'ok'], failed: ['未完成', 'bad'], cancelled: ['已停止', 'neutral'], expired: ['已到期', 'neutral'], budget_exhausted: ['达到限额', 'warn'], access_changed: ['权限已变化', 'warn'] };
export function xiaozhuTaskStatusLabel(task: AgentTaskView): string {
  if (task.contentRestricted) return '权限已变化';
  if (task.runnerStatus === 'heartbeat_stale') return '执行进度暂未更新';
  if (task.runnerStatus === 'awaiting_reclaim') return '待重新领取';
  if (task.state === 'queued' && task.executionIssue?.retryAt) return '模型重试中';
  if (task.state === 'running' && task.executionStage === 'model') return '正在等待模型';
  if (task.state === 'waiting_human' && task.questions?.some(question => !question.answeredAt)) return '等待补充资料';
  return STATE[task.state][0];
}
const RISK_TONE: Record<string, Tone> = { low: 'neutral', medium: 'warn', high: 'bad' };
const KIND_ICON = { read: Search, write: PenLine, ask: HelpCircle, wait: Clock, note: Check };
export const dayKey = (iso: string) => {
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai',}) : '';
};
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
  const key = dayKey(iso), today = dayKey(safeNow.toISOString()), yesterday = dayKey(new Date(safeNow.getTime() - 86400_000).toISOString());
  return key === today ? uiText('今天') : key === yesterday ? uiText('昨天') : d.toLocaleDateString(interfaceLocale(), {timeZone:'Asia/Shanghai',  month: 'long', day: 'numeric' });
}
const clock = (iso: string) => {
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleTimeString(interfaceLocale(), {timeZone:'Asia/Shanghai',  hour: '2-digit', minute: '2-digit', hour12: false }) : '—';
};
// 旧记录没有服务端给出的页面时按类型兜底；新记录用 ref.view / section。
const VIEW: Record<string, string> = {
  order: 'orders/detail',
  order_line: 'orders/detail',
  customer: 'crm',
  contact: 'crm',
  opportunity: 'crm',
  crm_followup: 'crm',
  development: 'development/detail',
  product: 'products',
  sample_request: 'samples',
  purchase: 'procurement',
  rfq: 'procurement',
  receipt: 'procurement',
  shipment: 'shipments',
  shipping_plan: 'shipments',
  packing: 'shipments',
  customs: 'customs',
  letter_of_credit: 'customs',
  rebate_claim: 'customs',
  invoice: 'invoices',
  receipt_record: 'payment-vouchers',
  payable_bill: 'payment-vouchers',
  payable_settlement: 'payment-vouchers',
  payment_request: 'payment-vouchers',
  payment_plan: 'payment-vouchers',
  supplier_payment: 'payment-vouchers',
  payable_deduction: 'payment-vouchers',
  quotation: 'quotations',
  supplier: 'suppliers',
  email: 'emails',
  production: 'production-board',
  qc_task: 'qc-workbench',
  qc_report: 'qc-workbench',
  stock: 'inventory',
  warehouse: 'inventory',
  bom: 'bom',
  fabric_cost_standard: 'pricing',
  fabric_cost_snapshot: 'pricing',
  risk: 'risks',
  claim: 'claims',
  pending_review: 'approvals',
  todo_task: 'cockpit',
  workspace_member: 'settings',
  company_settings_summary: 'settings',
};

type OpenRecord = (view: string, id: string, target?: import('../../nav').RouteTarget) => void;
function Elapsed({ since }: { since: string }) {
  const [now, setNow] = React.useState(Date.now);
  React.useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [since]);
  const start = Date.parse(since);
  if (!Number.isFinite(start)) return null;
  const seconds = Math.max(0, Math.floor((now - start) / 1000));
  return <span className="mist-xz-elapsed" role="timer" aria-live="off">· {ui`${seconds} 秒`}</span>;
}

function Trail({ task, items, active, activeLabel, since, recovering, onOpen, canOpen, onPreviewAttachment, maskText = raw => raw || '' }: {
  task: AgentTaskView; items: AgentTaskTrailItem[]; active: boolean; activeLabel?: string; since?: string; recovering?: boolean; onOpen: OpenRecord;
  canOpen?: (view: string, id: string, target?: import('../../nav').RouteTarget) => boolean;
  onPreviewAttachment?: ThreadActions['onPreviewAttachment'];
  maskText?: (raw?: string | null) => string;
}) {
  const [expanded, setExpanded] = React.useState<boolean>();
  const open = expanded ?? active;
  const label = uiText(activeLabel ?? '正在办理');
  return <div className="mist-xz-trail" data-open={open || undefined}>
    {active && <div className="mist-xz-progress">
      <span role="status" className={recovering?undefined:'mist-xz-shimmer'}>{label}</span>
      {since && <Elapsed since={since} />}
    </div>}
    {!!items.length && <button type="button" className="mist-xz-trail-h" aria-expanded={open} onClick={() => setExpanded(!open)}>
      {uiText('办理过程')}<ChevronRight size={13} />
    </button>}
    {open && !!items.length && <ol className="mist-xz-steps" aria-live={active ? 'polite' : 'off'} aria-relevant="additions text">
      {items.map((step, n) => {
        const ref = step.ref;
        const view = ref && (ref.view ?? VIEW[ref.type]);
        const canOpenStepRef = Boolean(ref && view && (!canOpen || canOpen(view, ref.id, ref.section ? { section: ref.section } : undefined)));
        const attachment = step.taskAttachmentId && task.attachments?.find(file => file.id === step.taskAttachmentId);
        return <li key={n} data-failed={step.failed || undefined}>
          <Icon icon={KIND_ICON[step.kind]} size="xs" />
          <div className="mist-xz-step-body">
            {ref && view && canOpenStepRef
              ? <button type="button" className="mist-xz-ref" onClick={() => onOpen(view, ref.id, ref.section ? { section: ref.section } : undefined)}>{maskText(step.label)}</button>
              : attachment && onPreviewAttachment ? <button type="button" className="mist-xz-ref" onClick={() => step.taskAttachmentPage === undefined
                ? onPreviewAttachment(task, attachment) : onPreviewAttachment(task, attachment, step.taskAttachmentPage)}>{uiText(maskText(step.label))}</button>
              : <span>{uiText(maskText(step.label))}</span>}
            {step.progress && <p>{maskText(step.progress)}</p>}
            {!!step.refs?.length && <p>{step.refs.map(({ id, label, type, view, section }, index) => {
              const targetView = view ?? VIEW[type];
              const safeRefLabel = maskText(label);
              return <React.Fragment key={id}>
                {index > 0 && ' · '}
                {targetView && (!canOpen || canOpen(targetView, id, section ? { section } : undefined))
                  ? <button type="button" className="mist-xz-ref" onClick={() => onOpen(targetView, id, section ? { section } : undefined)}>{safeRefLabel}</button>
                  : <span>{safeRefLabel}</span>}
              </React.Fragment>;
            })}</p>}
            {step.detail && <p>{uiText(maskText(step.detail))}</p>}
          </div>
        </li>;
      })}
    </ol>}
  </div>;
}

function Question({ task, onAnswer, busy, maskText = raw => raw || '' }: { task: AgentTaskView; onAnswer: (task: AgentTaskView, id: string, text: string) => void | Promise<unknown>; busy?: boolean; maskText?: (raw?: string | null) => string }) {
  const [text, setText] = React.useState('');
  const ime = useImeEnterGuard();
  const sendingRef = React.useRef(false);
  const busyRef = React.useRef(Boolean(busy));
  busyRef.current = Boolean(busy);
  const open = (task.questions ?? []).find(q => !q.answeredAt);
  React.useEffect(() => {
    if (!busy) sendingRef.current = false;
  }, [busy, open?.id]);
  if (!open || !task.canControl) return null;
  const send = () => {
    if (!text.trim() || busy || sendingRef.current) return;
    sendingRef.current = true;
    const release = () => { sendingRef.current = false; };
    try {
      const result: unknown = onAnswer(task, open.id, text);
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).then(release, release);
      } else {
        queueMicrotask(() => { if (!busyRef.current) release(); });
      }
    } catch (err) {
      release();
      throw err;
    }
  };
  return <div className="mist-xz-card" data-tone="ask"><div className="mist-xz-card-h"><Icon icon={HelpCircle} size="sm" /><b>{uiText('小竹想先确认')}</b></div>
    <p>{maskText(open.question)}</p>
    <div className="mist-xz-answer"><input aria-label={uiText('回答小竹')} value={text} maxLength={2000} disabled={busy} placeholder={uiText('输入回答')} onChange={e => setText(e.target.value)} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} onBlur={ime.onBlur} onKeyDown={e => { if (e.key === 'Enter' && !ime.isImeEvent(e)) { e.preventDefault(); send(); } }} />
      <Button size="sm" variant="ai" data-ai-sensitive="true" loading={busy} disabled={busy||!text.trim()} onClick={send}>{uiText('回答')}</Button></div></div>;
}

function ProposalCard({ proposal, state, onOpen, onDecide, onRecover, blocked }: {
  proposal: AgentProposal; state?: MistState | null; onOpen: (id: string) => void; onDecide?: (id: string, confirm: boolean) => Promise<void>;
  onRecover?: (id:string)=>Promise<void>; blocked?: boolean;
}) {
  const session = useOptionalMistSession();
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const canReadProcurementPrice = !session || typeof session.hasPermission !== 'function' || session.hasPermission('procurement:write') || session.hasPermission('reports:admin');
  const canReadEmails = !session || typeof session.hasPermission !== 'function' || session.hasPermission('emails:read');
  const canReadCost = !session || typeof session.hasPermission !== 'function' || session.hasPermission('sensitive:cost') || session.hasPermission('pricing:read') || session.hasPermission('pricing:admin') || session.hasPermission('reports:admin') || session.hasPermission('quotations:approve');
  const canReadFabricCost = !session || typeof session.hasPermission !== 'function' || session.hasPermission('sensitive:cost') || session.hasPermission('pricing:admin');
  const canReadBomCost = !session || typeof session.hasPermission !== 'function' || session.hasPermission('sensitive:cost') || session.hasPermission('bom:write') || session.hasPermission('bom:admin') || session.hasPermission('reports:admin');
  const canReadProfit = !session || typeof session.hasPermission !== 'function' || session.hasPermission('sensitive:profit');
  const canReadCompanyBank = !session || typeof session.hasPermission !== 'function' || session.hasPermission('vouchers:write');
  const canReadSupplierBank = !session || typeof session.hasPermission !== 'function' || session.hasPermission('invoices:write') || session.hasPermission('vouchers:read') || session.hasPermission('vouchers:write');
  const fullVisibility = canReadCustomers && canReadSuppliers && canReadProcurementPrice && canReadEmails && canReadCost && canReadFabricCost && canReadBomCost && canReadProfit && canReadCompanyBank && canReadSupplierBank;
  const risk = agentProposalRisk(proposal, state);
  const mail = mailProposalDetails(proposal, state, { canReadCustomers, canReadSuppliers, canReadEmails });
  const unavailable = !!proposal.taskBlocked || !!proposal.unavailable || !!mail?.reason;
  const quick = !!onDecide && risk === 'low' && !unavailable && !commandRequiresSignature(proposal.command);
  const [busy, setBusy] = React.useState(false);
  const busyRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const decide = async (confirm:boolean) => {
    if (!onDecide || blocked || busy || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try { await onDecide(proposal.id,confirm); } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };
  const recover=async()=>{
    if(!onRecover||busy||busyRef.current)return;
    busyRef.current = true;
    setBusy(true);
    try { await onRecover(proposal.id); } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };
  const summaryLines = fullVisibility
    ? proposal.summary.slice(0, 5)
    : (() => {
        const display = formatProposalDisplay(proposal, state, { canReadCustomers, canReadSuppliers, canReadProcurementPrice, canReadEmails, canReadCost, canReadFabricCost, canReadBomCost, canReadProfit, canReadCompanyBank, canReadSupplierBank });
        return [display.title, ...display.subtitleLines].filter(Boolean).slice(0, 5);
      })();
  return <div className="mist-xz-card" data-ai-guide="agent-proposal.thread-card" data-ai-guide-label={uiText('需要你确认')}><div className="mist-xz-card-h"><Icon icon={ShieldCheck} size="sm" /><b>{uiText('需要你确认')}</b><Pill tone={RISK_TONE[risk]}>{uiText(AGENT_RISK_LABEL[risk])}</Pill></div>
    <ul>{summaryLines.map((line, i) => <li key={i}>{line}</li>)}</ul>
    {unavailable&&<p role="status">{uiText(proposal.taskBlocked||mail?.reason||'提议暂不可执行')}</p>}
    {onRecover?<div className="mist-row">
      <Pill tone="warn">{uiText('结果待核对')}</Pill>
      <Button size="sm" variant="quiet" loading={busy} disabled={busy} onClick={()=>void recover()}>{uiText('核对原请求')}</Button>
    </div>:<div className="mist-row">{quick ? <><Button size="sm" variant="ai" loading={busy} disabled={busy||blocked} onClick={() => void decide(true)}>{uiText('确认执行')}</Button><Button size="sm" variant="quiet" disabled={busy||blocked} onClick={() => void decide(false)}>{uiText('拒绝')}</Button><span className="mist-spacer" /><Button size="sm" variant="quiet" disabled={busy} onClick={() => onOpen(proposal.id)}>{uiText('查看并确认')}</Button></> : <Button size="sm" variant="ai" onClick={() => onOpen(proposal.id)}>{uiText(unavailable?'查看详情':'查看并确认')}</Button>}</div>}
  </div>;
}

export type ThreadActions = {
  onAnswer: (task: AgentTaskView, id: string, text: string) => void | Promise<unknown>;
  onCancel: (task: AgentTaskView) => void;
  onResume?: (task: AgentTaskView) => void;
  onVoiceTask?: (task: AgentTaskView, questionId?: string) => void;
  controls?: Record<string,TaskControlState>;
  composerStopTaskId?: string;
  onRetry?: (task: AgentTaskView) => void;
  retryBlocked?: boolean;
  onCopy: (text: string) => void;
  onDraft: (text: string) => void;
  onAutomate: (text: string) => void;
  onOpenRecord: OpenRecord;
  canOpenRecord?: (view: string, id: string, target?: import('../../nav').RouteTarget) => boolean;
  onProposal: (id: string) => void;
  onBatchConfirm?: (proposals: AgentProposal[]) => void;
  onDecide?: (id: string, confirm: boolean) => Promise<void>;
  proposalsBlocked?: boolean;
  pendingProposalId?: string;
  onRecoverProposal?: (id:string)=>Promise<void>;
  onOpenFile?: (fileId: string) => void;
  onDownloadAttachment?: (task: AgentTaskView, file: TaskAttachment) => Promise<void>;
  onPreviewAttachment?: (task: AgentTaskView, file: TaskAttachment, pdfPage?: number) => void;
  onReuseAttachment?: (task: AgentTaskView, file: TaskAttachment) => void;
};

export function PreviewOriginal({name,onPreview}: {name:string;onPreview:()=>void}) {
  return <IconButton size="sm" icon={Eye} label={uiText('预览原附件')+' '+name} preserveLabel onClick={onPreview}/>;
}

export function DownloadOriginal({name, onDownload}: {name:string;onDownload:()=>Promise<void>}) {
  const [busy,setBusy]=React.useState(false);
  const busyRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; busyRef.current = false; };
  }, []);
  const download=async()=>{
    if(busy || busyRef.current)return;
    busyRef.current = true;
    setBusy(true);
    try { await onDownload(); } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };
  return <IconButton size="sm" icon={Download} label={uiText(busy?'正在下载附件':'下载原附件')+' '+name} preserveLabel disabled={busy} onClick={()=>void download()}/>;
}

/** 本轮确认后生成的文件：放在回答下方，点开即下载。 */
function ProducedFiles({ proposals, onOpen, maskText = raw => raw || '' }: { proposals: AgentProposal[]; onOpen: (fileId: string) => void; maskText?: (raw?: string | null) => string }) {
  return <div className="mist-xz-files">{proposals.map(p => { const safeFileName = maskText(p.produced!.fileName); return <button key={p.id} type="button" className="mist-xz-file" title={safeFileName} onClick={() => onOpen(p.produced!.fileId)}><Icon icon={FileText} size="sm" /><span>{safeFileName}</span><Icon icon={Download} size="xs" /></button>; })}</div>;
}

export function XiaozhuTurnShell({ children, status }: { children: React.ReactNode; status?: React.ReactNode }) {
  // 头像已表明是小竹，不再逐条写名字；状态只在未完成时出现，时间放在操作行。
  return <div className="mist-xz-ai"><span className="mist-xz-avatar" aria-label={uiText('小竹')}><AIBadge icon={AssistantEyes} /></span><div className="mist-xz-ai-b">{status && <div className="mist-xz-ai-meta">{status}</div>}{children}</div></div>;
}

export function XiaozhuThread({ tasks, index, proposals, state: stateProp, currentUserId: userIdProp, ...actions }: { tasks: AgentTaskView[]; index: RecordRef[]; proposals: AgentProposal[]; state?: MistState | null; currentUserId?: string } & ThreadActions) {
  const workspaceCtx = useOptionalMistWorkspace();
  const workspaceState = workspaceCtx?.state ?? null;
  const session = useOptionalMistSession();
  const state = stateProp !== undefined ? stateProp : workspaceState;
  const currentUserId = userIdProp ?? session?.user?.id;
  const threadSourceOpts = React.useMemo(() => ({
    canReadCustomers: !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read'),
    canReadSuppliers: !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read'),
    hiddenKeys: new Set(workspaceCtx?.workspace?.access?.hidden?.map(section => section.key) ?? []),
  }), [session, workspaceCtx?.workspace?.access?.hidden]);
  const hiddenThreadTokens = React.useMemo(
    () => (state
      ? collectHiddenTextTokens(
          state,
          { canReadCustomers: threadSourceOpts.canReadCustomers, canReadSuppliers: threadSourceOpts.canReadSuppliers },
          hiddenSideContactData(state, threadSourceOpts.canReadCustomers, threadSourceOpts.canReadSuppliers).hiddenTerms,
        )
      : []),
    [state, threadSourceOpts.canReadCustomers, threadSourceOpts.canReadSuppliers],
  );
  const maskThreadText = React.useCallback(
    (raw?: string | null) => (raw && hiddenThreadTokens.length ? replaceHiddenCounterpartyNames(raw, hiddenThreadTokens, uiText('已隐藏')) : (raw || '')),
    [hiddenThreadTokens],
  );
  const canOpenTrailRecord = actions.canOpenRecord ?? (
    session?.canAccessView
      ? (view: string, id: string, target?: import('../../nav').RouteTarget) => canOpenMistView(
          { view, id, section: target?.section },
          { canAccessView: session.canAccessView, platformOperator: session.user?.platformRole === 'platform_admin', hasPermission: session.hasPermission, hiddenSections: threadSourceOpts.hiddenKeys },
          false,
        )
      : undefined
  );
  const convKey = tasks[0]?.conversationId ?? tasks[0]?.id ?? '';
  const liveTrackRef = React.useRef<{ convKey: string; seenIds: Set<string>; animatableIds: Set<string> }>({
    convKey,
    seenIds: new Set(tasks.map(t => t.id)),
    animatableIds: new Set(tasks.filter(t => !t.result || COWORK_ACTIVE.includes(t.state)).map(t => t.id)),
  });
  if (liveTrackRef.current.convKey !== convKey) {
    liveTrackRef.current = {
      convKey,
      seenIds: new Set(tasks.map(t => t.id)),
      animatableIds: new Set(tasks.filter(t => !t.result || COWORK_ACTIVE.includes(t.state)).map(t => t.id)),
    };
  } else {
    for (const t of tasks) {
      if (!liveTrackRef.current.seenIds.has(t.id)) {
        liveTrackRef.current.seenIds.add(t.id);
        if (!t.result || COWORK_ACTIVE.includes(t.state)) {
          liveTrackRef.current.animatableIds.add(t.id);
        }
      } else if (!t.result || COWORK_ACTIVE.includes(t.state)) {
        liveTrackRef.current.animatableIds.add(t.id);
      }
    }
  }
  const initialCompletedIds = React.useMemo(
    () => new Set(tasks.filter(t => Boolean(t.result) && !COWORK_ACTIVE.includes(t.state) && !liveTrackRef.current.animatableIds.has(t.id)).map(t => t.id)),
    [tasks, convKey],
  );
  let lastDay = '';
  // 对话跨天时才分日期；单日对话的日期已在左栏分组里。
  const multiDay = new Set(tasks.map(t => dayKey(t.createdAt))).size > 1;
  return <div className="mist-xz-thread">{tasks.map(t => {
    const day = dayKey(t.createdAt), divider = multiDay && day !== lastDay; lastDay = day;
    if (t.contentRestricted) return <div className="mist-xz-turn" key={t.id} data-task-state={t.state} data-task-id={t.id}>
      {divider && <div className="mist-xz-day"><span>{dayLabel(t.createdAt)}</span></div>}
      <XiaozhuTurnShell status={<span role="status"><Pill tone="warn">{uiText('权限已变化')}</Pill></span>}>
        <time className="mist-xz-time" dateTime={t.updatedAt}>{clock(t.updatedAt || t.createdAt)}</time>
      </XiaozhuTurnShell>
    </div>;
    const openQuestion = t.questions?.find(q=>!q.answeredAt);
    const active = COWORK_ACTIVE.includes(t.state), asking = t.state === 'waiting_human' && !!openQuestion;
    const control = actions.controls?.[t.id];
    const pending = t.waitingProposalIds.map(id => proposals.find(p => p.id === id && p.state === 'pending')).filter((p): p is AgentProposal => !!p);
    const batchablePending = pending.filter(p => isBatchConfirmableDraftProposal(p, currentUserId, state, threadSourceOpts));
    const produced = proposals.filter(p => p.taskId === t.id && p.state === 'confirmed' && p.produced && !p.unavailable);
    const request = splitRequest(t.instructions), done = !active && t.state !== 'waiting_human', working = active && !asking && !pending.length;
    const shownResult = t.result || (active ? t.streamingResult : '') || '';
    const retryable = done && !!request.trim() && t.state !== 'access_changed'
      && (!t.attachments?.length || (!!t.conversationId && ['succeeded','failed','cancelled','expired','budget_exhausted'].includes(t.state)));
    const activeLabel = t.runnerStatus ? xiaozhuTaskStatusLabel(t) : t.state === 'queued' ? (t.executionIssue?.retryAt ? '模型重试中' : '待执行')
      : t.state === 'waiting_time' || t.state === 'waiting_condition' ? STATE[t.state][0]
      : t.streamingStatus ? maskThreadText(t.streamingStatus)
      : t.executionStage === 'model' ? '正在等待模型' : undefined;
    const status = !active && t.state !== 'succeeded' ? <Pill tone={STATE[t.state][1]}>{uiText(STATE[t.state][0])}</Pill> : undefined;
    const safeRequest = maskThreadText(request);
    const safeShownResult = maskThreadText(shownResult);
    const safeTaskName = maskThreadText(t.name);
    const maskedAttachments = t.attachments?.map(file => ({ ...file, name: maskThreadText(file.name) }));
    return <div className="mist-xz-turn" key={t.id} data-task-state={t.state} data-task-id={t.id}>
      {divider && <div className="mist-xz-day"><span>{dayLabel(t.createdAt)}</span></div>}
      <div className="mist-xz-user">{safeRequest}
        {!!t.attachments?.length && <div className="mist-xz-sources" aria-label={uiText('附件')}>
          {t.attachments.map(file => {
            const safeAttName = maskThreadText(file.name);
            return <span className="mist-xz-source" key={file.id} data-attachment><span title={safeAttName}>{safeAttName}</span>
            {actions.onPreviewAttachment&&<PreviewOriginal name={safeAttName} onPreview={()=>actions.onPreviewAttachment?.(t,file)}/>}
            {actions.onDownloadAttachment&&<DownloadOriginal name={safeAttName} onDownload={()=>actions.onDownloadAttachment!(t,file)}/>}
            {actions.onReuseAttachment && t.conversationId && <IconButton size="sm" icon={Link2} label={uiText('引用附件')+' '+safeAttName} onClick={() => actions.onReuseAttachment?.(t,file)} />}
          </span>;
          })}
        </div>}
      </div>
      <XiaozhuTurnShell status={status}>
        {(!!t.trail?.length || (working && !shownResult)) && <Trail task={t} items={t.trail ?? []} active={working} activeLabel={activeLabel} recovering={!!t.runnerStatus} since={t.runnerStatus==='heartbeat_stale'?t.lastHeartbeatAt??undefined:t.executionStageSince} onOpen={actions.onOpenRecord} canOpen={canOpenTrailRecord} onPreviewAttachment={actions.onPreviewAttachment} maskText={maskThreadText} />}
        {shownResult && <XiaozhuResultMarkdown text={safeShownResult} active={active} animate={!initialCompletedIds.has(t.id)} index={index} onOpen={actions.onOpenRecord} attachments={maskedAttachments}
          onOpenAttachment={actions.onPreviewAttachment ? file => { const orig = t.attachments?.find(a => a.id === file.id) ?? file; actions.onPreviewAttachment?.(t, orig); } : undefined} />}
        {active && t.checkpoint && !shownResult && !working && <p className="mist-xz-note">{maskThreadText(t.checkpoint)}</p>}
        {!active && t.state !== 'succeeded' && !shownResult && t.checkpoint && <p className="mist-xz-note">{maskThreadText(t.checkpoint)}</p>}
        {!!produced.length && actions.onOpenFile && <ProducedFiles proposals={produced} onOpen={actions.onOpenFile} maskText={maskThreadText} />}
        {asking && <Question key={openQuestion?.id} task={t} onAnswer={actions.onAnswer} busy={control?.busy} maskText={maskThreadText} />}
        {control?.error&&(active||t.state==='paused'||t.state==='budget_exhausted')&&<p className="mist-xz-note" role="status">{maskThreadText(uiText(control.error))}</p>}
        {batchablePending.length >= 2 && actions.onBatchConfirm && (
          <div className="mist-xz-card" data-tone="batch" data-xiaozhu-thread-batch-bar={t.id}>
            <div className="mist-row" style={{ gap: 8, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <span>{ui`本轮有 ${batchablePending.length} 条待确认草稿`}</span>
              <Button size="sm" variant="ai" disabled={actions.proposalsBlocked} onClick={() => actions.onBatchConfirm?.(batchablePending)}>
                {uiText('批量确认草稿')}
              </Button>
            </div>
          </div>
        )}
        {pending.map(p => <ProposalCard key={p.id} proposal={p} state={state} onOpen={actions.onProposal} onDecide={actions.onDecide}
          blocked={actions.proposalsBlocked} onRecover={actions.pendingProposalId===p.id?actions.onRecoverProposal:undefined}/>)}
        <div className="mist-xz-acts">
          {t.state === 'paused' && t.canControl && actions.onResume &&
            <Button size="sm" variant="ai" icon={Play} data-ai-sensitive="true"
              aria-label={safeTaskName ? uiText('继续办理')+' '+safeTaskName : uiText('继续办理')}
              disabled={control?.busy} loading={control?.busy} onClick={() => actions.onResume?.(t)}>{uiText('继续办理')}</Button>}
          {actions.onVoiceTask && t.executor==='platform' && t.conversationId && t.canControl && (active || t.state==='paused') &&
            <Button size="sm" variant="quiet" icon={Mic} aria-label={safeTaskName ? uiText('语音接续')+' '+safeTaskName : uiText('语音接续')}
              disabled={control?.busy} onClick={() => actions.onVoiceTask?.(t,openQuestion?.id)}>{uiText('语音接续')}</Button>}
          {t.canControl && (active || t.state === 'paused' || t.state === 'budget_exhausted') && actions.composerStopTaskId!==t.id && <Button size="sm" variant="quiet" icon={Square} data-ai-sensitive="true"
            aria-label={safeTaskName ? uiText(t.state === 'budget_exhausted' ? '结束并释放名额' : '停止任务')+' '+safeTaskName : undefined}
            disabled={control?.busy} loading={control?.busy} onClick={() => actions.onCancel(t)}>{uiText(t.state === 'budget_exhausted' ? '结束并释放名额' : '停止')}</Button>}
          {done && t.result && <><IconButton size="sm" icon={Copy} label={uiText('复制')} onClick={() => actions.onCopy(maskThreadText(t.result))} /><IconButton size="sm" icon={FileText} label={uiText('保存草稿')} onClick={() => actions.onDraft(maskThreadText(t.result))} /></>}
          {retryable && actions.onRetry && (
            <IconButton
              size="sm"
              icon={RotateCcw}
              label={uiText('重新提问')}
              {...(actions.retryBlocked ? { title: uiText('请先清空当前输入或等待任务完成后重新提问') } : {})}
              disabled={actions.retryBlocked}
              onClick={() => actions.onRetry?.(t)}
            />
          )}
          {done && t.state === 'succeeded' && <IconButton size="sm" icon={Zap} label={uiText('设为自动规则')} onClick={() => actions.onAutomate(safeRequest)} />}
          {done && <time className="mist-xz-time" dateTime={t.updatedAt}>{clock(t.updatedAt || t.createdAt)}</time>}
        </div>
      </XiaozhuTurnShell>
    </div>;
  })}</div>;
}
