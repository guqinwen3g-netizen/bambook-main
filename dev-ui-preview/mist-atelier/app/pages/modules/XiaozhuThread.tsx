import { XiaozhuRestoreOriginal } from './XiaozhuRestoreOriginal';
/** 小竹对话：请求、办理过程、结果、追问和待确认事项都在同一条对话里，不用离开页面。 */
import React from 'react';
import { ChevronRight, Copy, Download, Eye, FileText, RotateCcw, Zap, ShieldCheck, Search, PenLine, HelpCircle, Clock, Check, Square, Link2, Mic } from 'lucide-react';
import { AIBadge, AssistantEyes, Button, Icon, IconButton, Pill, type Tone } from '../../../../../components/mist';
import { activeAgentTaskStep, agentTaskActivityText, type AgentTaskTrailItem, type AgentTaskView } from '../../../../../server/src/shared/mistAgentTasks';
import { taskAttachmentLabels, taskAttachmentChoicesForQuestion, taskVisualPdfPageChoices, type TaskAttachmentTarget, type TaskAttachment } from '../../../../../server/src/shared/mistTaskAttachments';
import { agentProposalRisk, AGENT_RISK_LABEL, type AgentProposal } from '../../../../../server/src/shared/mistAgentProposals';
import { ui, uiText, interfaceLocale } from '../../../../../services/interfaceLanguage';
import { activeModelFallbackSince, isWaitingForModelQuota, xiaozhuModelRetryAt, xiaozhuModelWaitLabel, xiaozhuPreparedMedia } from '../../runtime/xiaozhuActivity';
import { COWORK_ACTIVE, splitRequest, type TaskControlState } from '../../runtime/xiaozhuCowork';
import { trailRecordDestination } from '../../runtime/xiaozhuRecords';
import { commandRequiresSignature } from '../../runtime/signatureRules';
import { XiaozhuPhaseTimer } from './XiaozhuPhaseTimer';
import { XiaozhuTaskMarkdown } from './XiaozhuMarkdown';
import { agentQuestionCopy } from '../agentQuestionCopy';
import { XiaozhuAttachmentChoices, XiaozhuVisualPageChoices, XiaozhuWorksheetChoices } from './XiaozhuAttachmentChoices';
import { XiaozhuAnswerFiles } from './XiaozhuAnswerFiles';

const STATE: Record<AgentTaskView['state'], [string, Tone]> = { queued: ['待执行', 'accent'], running: ['办理中', 'accent'], waiting_time: ['等待继续', 'neutral'], waiting_condition: ['等待资料变化', 'neutral'], waiting_human: ['待我确认', 'warn'], paused: ['已暂停', 'neutral'], succeeded: ['已完成', 'ok'], failed: ['未完成', 'bad'], cancelled: ['已停止', 'neutral'], expired: ['已到期', 'neutral'], budget_exhausted: ['达到限额', 'warn'], access_changed: ['权限已变化', 'warn'] };
export function xiaozhuTaskStatusLabel(task: AgentTaskView): string {
  if (task.contentRestricted) return '权限已变化';
  if (task.runnerStatus === 'heartbeat_stale') return '执行进度暂未更新';
  if (task.runnerStatus === 'awaiting_reclaim') return '待重新领取';
  const modelWait = xiaozhuModelWaitLabel(task);
  if (modelWait) return modelWait;
  if (task.state === 'waiting_human' && task.questions?.some(question => !question.answeredAt)) return '等待补充资料';
  return activeAgentTaskStep(task) ?? STATE[task.state][0];
}
const RISK_TONE: Record<string, Tone> = { low: 'neutral', medium: 'warn', high: 'bad' };
const KIND_ICON = { read: Search, write: PenLine, ask: HelpCircle, wait: Clock, note: Check };
export const dayKey = (iso: string) => new Date(iso).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai',});
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso), key = dayKey(iso), today = dayKey(now.toISOString()), yesterday = dayKey(new Date(now.getTime() - 86400_000).toISOString());
  return key === today ? uiText('今天') : key === yesterday ? uiText('昨天') : d.toLocaleDateString(interfaceLocale(), {timeZone:'Asia/Shanghai',  month: 'long', day: 'numeric' });
}
const clock = (iso: string) => new Date(iso).toLocaleTimeString(interfaceLocale(), {timeZone:'Asia/Shanghai',  hour: '2-digit', minute: '2-digit', hour12: false });
type OpenRecord = (view: string, id: string, target?: import('../../nav').RouteTarget) => void;
function sourceSummary(items:readonly AgentTaskTrailItem[], files:readonly TaskAttachment[],task:AgentTaskView):string {
  const records=new Set<string>(), attachments=new Set<string>();
  for(const item of items){
    if(item.kind!=='read'||item.completed!==true||item.failed)continue;
    if(item.ref)records.add(JSON.stringify([item.ref.type,item.ref.id]));
    for(const ref of item.refs??[])records.add(JSON.stringify([ref.type,ref.id]));
    if(item.taskAttachmentId)attachments.add(item.taskAttachmentId);
  }
  const latestPdf = [...items].reverse().find(item => item.kind==='read' && item.completed===true && !item.failed
    && item.taskAttachmentPageRange && item.detail && files.some(file=>file.id===item.taskAttachmentId));
  const boundary = agentTaskActivityText(latestPdf?.detail);
  const latestName = latestPdf && taskAttachmentLabels(files)[files.findIndex(file=>file.id===latestPdf.taskAttachmentId)];
  return [
    records.size ? ui`已读取 ${records.size} 条业务记录` : '',
    attachments.size ? ui`已摘录 ${attachments.size} 份附件` : '',
    ...xiaozhuPreparedMedia(task),
    latestName && boundary ? ui`${latestName}：${boundary}` : '',
  ].filter(Boolean).join(' · ');
}

function Trail({ task, items, active, activeLabel, since, retryAt, recovering, workLog, onOpen, onPreviewAttachment }: {
  task: AgentTaskView; items: AgentTaskTrailItem[]; active: boolean; activeLabel?: string; since?: string; retryAt?: string; recovering?: boolean; onOpen: OpenRecord;
  workLog?: ThreadActions['workLog'];
  onPreviewAttachment?: ThreadActions['onPreviewAttachment'];
}) {
  const [expanded, setExpanded] = React.useState<boolean>();
  const open = workLog?.expanded.get(task.id) ?? expanded ?? active;
  const label = uiText(activeLabel ?? '正在办理');
  const readingOrWaiting = task.state==='running' && (task.executionStage==='model' || task.executionStage==='tool');
  const waitingToRetry = !!retryAt || isWaitingForModelQuota(task);
  const summary = active && !recovering && !task.contentRestricted && (readingOrWaiting || waitingToRetry)
    ? sourceSummary(items,open?[]:task.attachments??[],task) : '';
  return <div className="mist-xz-trail" data-open={open || undefined}>
    {active && <div className="mist-xz-progress">
      <span role="status" className={recovering?undefined:'mist-xz-shimmer'}>{label}</span>
      {retryAt ? <XiaozhuPhaseTimer at={retryAt} countdown /> : since && <XiaozhuPhaseTimer at={since} />}
    </div>}
    {summary && <p className="mist-xz-note" aria-live="polite">{summary}</p>}
    {!!items.length && <button type="button" className="mist-xz-trail-h" aria-expanded={open} onClick={() => workLog ? workLog.setExpanded(task.id, !open) : setExpanded(!open)}>
      {uiText('办理过程')}<ChevronRight size={13} />
    </button>}
    {open && !!items.length && <ol className="mist-xz-steps" aria-live={active ? 'polite' : 'off'} aria-relevant="additions text">
      {items.map((step, n) => {
        const destination = !step.failed && step.completed!==false ? trailRecordDestination(step.ref) : undefined;
        const attachment = step.taskAttachmentId && task.attachments?.find(file => file.id === step.taskAttachmentId);
        return <li key={n} data-failed={step.failed || undefined}>
          <Icon icon={KIND_ICON[step.kind]} size="xs" />
          <div className="mist-xz-step-body">
            {destination
              ? <button type="button" className="mist-xz-ref" onClick={() => onOpen(destination.view,destination.id,destination.target)}>{step.label}</button>
              : attachment && onPreviewAttachment ? <button type="button" className="mist-xz-ref" onClick={() => step.taskAttachmentPage === undefined
                ? onPreviewAttachment(task, attachment) : onPreviewAttachment(task, attachment, step.taskAttachmentPage)}>{uiText(step.label)}</button>
              : <span>{uiText(step.label)}</span>}
            {step.progress && <p>{step.progress}</p>}
            {!!step.refs?.length && <p>{step.refs.map((ref, index) => {
              const item=!step.failed&&step.completed!==false?trailRecordDestination(ref):undefined;
              return <React.Fragment key={ref.id}>
                {index > 0 && ' · '}
                {item
                  ? <button type="button" className="mist-xz-ref" onClick={() => onOpen(item.view,item.id,item.target)}>{ref.label}</button>
                  : ref.label}
              </React.Fragment>;
            })}</p>}
            {step.detail && <p>{uiText(step.detail)}</p>}
          </div>
        </li>;
      })}
    </ol>}
  </div>;
}

function Question({ task, onAnswer, busy, draft }: { task: AgentTaskView; onAnswer: ThreadActions['onAnswer']; busy?: boolean;draft?:ThreadActions['answerDraft'] }) {
  const [localText, setLocalText] = React.useState('');
  const [localFiles, setLocalFiles] = React.useState<readonly File[]>([]);
  const open = (task.questions ?? []).find(q => !q.answeredAt);
  if (!open || !task.canControl) return null;
  const picker = taskAttachmentChoicesForQuestion(open, task.attachments);
  const text = draft?.read(task.id,open.id) ?? localText;
  const visualPages=taskVisualPdfPageChoices(open,task.attachments,text);
  const canAttach = task.canSupplementAttachments === true && !picker?.choices.length && !visualPages.length && !open.worksheetChoiceNames?.length;
  const files = canAttach ? draft?.readFiles?.(task.id, open.id) ?? localFiles : [];
  const change=(value:string)=>draft?draft.write(task.id,open.id,value):setLocalText(value);
  const send = () => {
    if (busy) return;
    if (files.length) onAnswer(task, open.id, text, files);
    else if (text.trim()) onAnswer(task, open.id, text);
  };
  return <div className="mist-xz-card" data-tone="ask"><div className="mist-xz-card-h"><Icon icon={HelpCircle} size="sm" /><b>{uiText('小竹想先确认')}</b></div>
    {picker?.choices.length ? <>
      <p>{uiText(picker.prompt)}</p>
      <XiaozhuAttachmentChoices {...picker} disabled={busy} onChoose={label => onAnswer(task, open.id, label)} />
    </> : <>
      {visualPages.length
        ? <XiaozhuVisualPageChoices choices={visualPages} value={text} disabled={busy} onChange={change} />
        : open.worksheetChoiceNames?.length
          ? <XiaozhuWorksheetChoices names={open.worksheetChoiceNames} disabled={busy}
              onChoose={name=>onAnswer(task,open.id,name)} />
          : <p className="mist-xz-question-copy">{agentQuestionCopy(open.question)}</p>}
      {canAttach && <XiaozhuAnswerFiles existing={task.attachments} files={files} disabled={busy}
        onChange={next => draft?.writeFiles ? draft.writeFiles(task.id, open.id, next) : setLocalFiles(next)} />}
      <div className={visualPages.length?"mist-row":"mist-xz-answer"}>
        {!visualPages.length&&<input aria-label={uiText('回答小竹')} value={text} maxLength={2000} disabled={busy} placeholder={uiText(open.worksheetChoiceNames?.length?'输入工作表名称':'输入回答')} onChange={e => change(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />}
        <Button size="sm" variant="ai" loading={busy} disabled={busy||(!text.trim()&&!files.length)} onClick={send}>{uiText('回答')}</Button>
      </div>
    </>}
  </div>;
}

function AnsweredQuestions({questions, renderAttachments}: {
  questions:AgentTaskView['questions'];
  renderAttachments:(fileIds:readonly string[])=>React.ReactNode;
}) {
  const answered=questions?.flatMap(question=>question.answeredAt && (question.answer||question.attachmentIds?.length)
    ? [{...question,answeredAt:question.answeredAt}] : [])??[];
  if(!answered.length)return null;
  return <div className="mist-xz-card">
    <div className="mist-xz-card-h"><Icon icon={Check} size="sm"/><b>{uiText('资料已补充')}</b></div>
    {answered.map(question=><div key={question.id} className="mist-col">
      <p className="mist-xz-question-copy">{agentQuestionCopy(question.question)}</p>
      <div><span className="mist-label">{uiText('本人答复')}</span>
        <time className="mist-xz-time" dateTime={question.answeredAt}>{clock(question.answeredAt)}</time></div>
      {question.answer && <p className="mist-xz-question-copy">{question.answer}</p>}
      {!!question.attachmentIds?.length && renderAttachments(question.attachmentIds)}
    </div>)}
  </div>;
}

function ProposalCard({ proposal, onOpen, onDecide, onRecover, blocked }: {
  proposal: AgentProposal; onOpen: (id: string) => void; onDecide?: (id: string, confirm: boolean) => Promise<void>;
  onRecover?: (id:string)=>Promise<void>; blocked?: boolean;
}) {
  const risk = agentProposalRisk(proposal);
  const unavailable = !!proposal.taskBlocked || !!proposal.unavailable;
  const quick = !!onDecide && risk === 'low' && !unavailable && !commandRequiresSignature(proposal.command);
  const [busy, setBusy] = React.useState(false);
  const decide = async (confirm:boolean) => {
    if (!onDecide || blocked || busy) return;
    setBusy(true);
    try { await onDecide(proposal.id,confirm); } finally { setBusy(false); }
  };
  const recover=async()=>{
    if(!onRecover||busy)return;
    setBusy(true);
    try { await onRecover(proposal.id); } finally { setBusy(false); }
  };
  return <div className="mist-xz-card"><div className="mist-xz-card-h"><Icon icon={ShieldCheck} size="sm" /><b>{uiText('需要你确认')}</b><Pill tone={RISK_TONE[risk]}>{uiText(AGENT_RISK_LABEL[risk])}</Pill></div>
    <ul>{proposal.summary.slice(0, 5).map((line, i) => <li key={i}>{line}</li>)}</ul>
    {unavailable&&<p role="status">{uiText(proposal.taskBlocked||'提议暂不可执行')}</p>}
    {onRecover?<div className="mist-row">
      <Pill tone="warn">{uiText('结果待核对')}</Pill>
      <Button size="sm" variant="quiet" loading={busy} disabled={busy} onClick={()=>void recover()}>{uiText('核对原请求')}</Button>
    </div>:<div className="mist-row">{quick ? <><Button size="sm" variant="ai" loading={busy} disabled={busy||blocked} onClick={() => void decide(true)}>{uiText('确认执行')}</Button><Button size="sm" variant="quiet" disabled={busy||blocked} onClick={() => void decide(false)}>{uiText('拒绝')}</Button><span className="mist-spacer" /><Button size="sm" variant="quiet" disabled={busy} onClick={() => onOpen(proposal.id)}>{uiText('查看并确认')}</Button></> : <Button size="sm" variant="ai" onClick={() => onOpen(proposal.id)}>{uiText(unavailable?'查看详情':'查看并确认')}</Button>}</div>}
  </div>;
}

function ProgressRecheck({taskId,onRead}:{taskId:string;onRead:(taskId:string)=>Promise<void>}) {
  const running=React.useRef(false);
  const [busy,setBusy]=React.useState(false);
  const read=async()=>{
    if(running.current)return;
    running.current=true;
    setBusy(true);
    try{await onRead(taskId);}finally{running.current=false;setBusy(false);}
  };
  return <Button size="sm" variant="quiet" loading={busy} disabled={busy} onClick={()=>void read()}>{uiText('重新读取进度')}</Button>;
}

export type ThreadActions = {
  onAnswer: (task: AgentTaskView, id: string, text: string, files?: readonly File[]) => void;
  onCheckAnswer?: (task: AgentTaskView, questionId: string) => void;
  onCancel: (task: AgentTaskView) => void;
  onResume?: (task: AgentTaskView) => void;
  onCheckResume?: (task: AgentTaskView) => void;
  onCheckStop?: (task: AgentTaskView) => void;
  onVoiceTask?: (task: AgentTaskView, questionId?: string) => void;
  answerDraft?: {
    read:(taskId:string,questionId:string)=>string;
    write:(taskId:string,questionId:string,text:string)=>void;
    readFiles?:(taskId:string,questionId:string)=>readonly File[];
    writeFiles?:(taskId:string,questionId:string,files:readonly File[])=>void;
  };
  controls?: Record<string,TaskControlState>;
  staleProgressIds?: ReadonlySet<string>;
  onRecheckProgress?: (taskId: string) => Promise<void>;
  onCheckAnswerReceipt?: (taskId: string) => void;
  offerProgressRecheck?: boolean;
  workLog?: { expanded: ReadonlyMap<string, boolean>; setExpanded: (taskId: string, expanded: boolean) => void };
  composerStopTaskId?: string;
  onRetry?: (task: AgentTaskView) => void;
  retryBlocked?: boolean;
  originalRepairWorkspaceId?: string;
  onOriginalRestored?: (taskId:string,signal:AbortSignal,item?:AgentTaskView)=>void;
  onOriginalAccessChanged?: (item:AgentTaskView)=>void;
  onCopy: (text: string) => void;
  onDraft: (task: AgentTaskView) => void;
  onAutomate: (text: string) => void;
  onOpenRecord: OpenRecord;
  onProposal: (id: string) => void;
  onRefreshProposals?: () => void;
  refreshingProposals?: boolean;
  onDecide?: (id: string, confirm: boolean) => Promise<void>;
  proposalsBlocked?: boolean;
  pendingProposalId?: string;
  onRecoverProposal?: (id:string)=>Promise<void>;
  onOpenFile?: (fileId: string) => void;
  onDownloadAttachment?: (task: AgentTaskView, file: TaskAttachment) => Promise<void>;
  onPreviewAttachment?: (task: AgentTaskView, file: TaskAttachment, target?:TaskAttachmentTarget) => void;
  onReuseAttachment?: (task: AgentTaskView, file: TaskAttachment) => void;
};

export function PreviewOriginal({name,onPreview}: {name:string;onPreview:()=>void}) {
  return <IconButton size="sm" icon={Eye} label={uiText('预览原附件')+' '+name} onClick={onPreview}/>;
}

export function DownloadOriginal({name, onDownload}: {name:string;onDownload:()=>Promise<void>}) {
  const [busy,setBusy]=React.useState(false);
  const download=async()=>{
    if(busy)return;
    setBusy(true);
    try { await onDownload(); } finally { setBusy(false); }
  };
  return <IconButton size="sm" icon={Download} label={uiText(busy?'正在下载附件':'下载原附件')+' '+name} disabled={busy} onClick={()=>void download()}/>;
}

/** 本轮确认后生成的文件：放在回答下方，点开即下载。 */
function ProducedFiles({ proposals, onOpen }: { proposals: AgentProposal[]; onOpen: (fileId: string) => void }) {
  return <div className="mist-xz-files">{proposals.map(p => <button key={p.id} type="button" className="mist-xz-file" title={p.produced!.fileName} onClick={() => onOpen(p.produced!.fileId)}><Icon icon={FileText} size="sm" /><span>{p.produced!.fileName}</span><Icon icon={Download} size="xs" /></button>)}</div>;
}

export function XiaozhuTurnShell({ children, status }: { children: React.ReactNode; status?: React.ReactNode }) {
  // 头像已表明是小竹，不再逐条写名字；状态只在未完成时出现，时间放在操作行。
  return <div className="mist-xz-ai"><span className="mist-xz-avatar" aria-label={uiText('小竹')}><AIBadge icon={AssistantEyes} /></span><div className="mist-xz-ai-b">{status && <div className="mist-xz-ai-meta">{status}</div>}{children}</div></div>;
}

export function XiaozhuThread({ tasks, proposals, ...actions }: { tasks: AgentTaskView[]; proposals: AgentProposal[] } & ThreadActions) {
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
    const attachmentLabels=taskAttachmentLabels(t.attachments);
    const pending = t.waitingProposalIds.map(id => proposals.find(p => p.id === id && p.state === 'pending')).filter((p): p is AgentProposal => !!p);
    const produced = proposals.filter(p => p.taskId === t.id && p.state === 'confirmed' && p.produced && !p.unavailable);
    const missingProposals = t.state === 'waiting_human' && pending.length < t.waitingProposalIds.length;
    const request = splitRequest(t.instructions), done = !active && t.state !== 'waiting_human';
    const working = active && t.state !== 'waiting_human' && !pending.length;
    const retryable = done && !!request.trim() && t.state !== 'access_changed'
      && (!t.attachments?.length || (!!t.conversationId && ['succeeded','failed','cancelled'].includes(t.state)));
    const progressStale = active && actions.staleProgressIds?.has(t.id);
    const quotaWait = isWaitingForModelQuota(t);
    const retryAt = progressStale ? undefined : xiaozhuModelRetryAt(t);
    const since = progressStale || quotaWait ? undefined : t.runnerStatus === 'heartbeat_stale' ? t.lastHeartbeatAt ?? undefined
      : activeModelFallbackSince(t) ?? t.executionStageSince;
    const hasSpecificStatus = t.runnerStatus || t.state === 'queued' || t.state === 'waiting_time'
      || t.state === 'waiting_condition' || (t.state === 'running' && t.executionStage === 'model');
    const activeLabel = progressStale ? '执行进度暂未更新' : hasSpecificStatus ? xiaozhuTaskStatusLabel(t) : activeAgentTaskStep(t);
    const status = progressStale && !working ? <span role="status"><Pill tone="warn">{uiText('执行进度暂未更新')}</Pill></span>
      : t.state === 'waiting_human' && !asking && !pending.length ? <span role="status"><Pill tone="warn">{uiText('待我确认')}</Pill></span>
      : !active && t.state !== 'succeeded' ? <Pill tone={STATE[t.state][1]}>{uiText(STATE[t.state][0])}</Pill> : undefined;
    const answerFileIds = new Set(t.questions?.flatMap(question => question.attachmentIds ?? []));
    const renderAttachments = (include: (id: string) => boolean) => {
      if (!t.attachments?.some(file => include(file.id))) return null;
      return <div className="mist-xz-sources" aria-label={uiText('附件')}>
        {t.attachments.map((file, attachmentIndex) => !include(file.id) ? null :
          <span className="mist-xz-source" key={file.id} data-attachment><span title={attachmentLabels[attachmentIndex]}>{attachmentLabels[attachmentIndex]}</span>
            {actions.onPreviewAttachment&&<PreviewOriginal name={attachmentLabels[attachmentIndex]} onPreview={()=>actions.onPreviewAttachment?.(t,file)}/>}
            {actions.onDownloadAttachment&&<DownloadOriginal name={attachmentLabels[attachmentIndex]} onDownload={()=>actions.onDownloadAttachment!(t,file)}/>}
            {actions.onReuseAttachment && t.conversationId && <IconButton size="sm" icon={Link2} label={uiText('引用附件')+' '+attachmentLabels[attachmentIndex]} onClick={() => actions.onReuseAttachment?.(t,file)} />}
          </span>)}
      </div>;
    };
    return <div className="mist-xz-turn" key={t.id} data-task-state={t.state} data-task-id={t.id}>
      {divider && <div className="mist-xz-day"><span>{dayLabel(t.createdAt)}</span></div>}
      <div className="mist-xz-user">{request}
        {renderAttachments(id=>!answerFileIds.has(id))}
      </div>
      <XiaozhuTurnShell status={status}>
        {(!!t.trail?.length || working) && <Trail task={t} items={t.trail ?? []} active={working} activeLabel={activeLabel} retryAt={retryAt} workLog={actions.workLog} recovering={progressStale || !!t.runnerStatus} since={since} onOpen={actions.onOpenRecord} onPreviewAttachment={actions.onPreviewAttachment} />}
        <AnsweredQuestions questions={t.questions} renderAttachments={ids=>renderAttachments(id=>ids.includes(id))}/>
        {t.result && <XiaozhuTaskMarkdown task={t} onOpen={actions.onOpenRecord}
          onOpenAttachment={actions.onPreviewAttachment ? (file,target) => target===undefined?actions.onPreviewAttachment?.(t,file):actions.onPreviewAttachment?.(t,file,target) : undefined} />}
        {active && t.checkpoint && !t.result && !working && <p className="mist-xz-note">{t.checkpoint}</p>}
        {!active && t.state !== 'succeeded' && !t.result && t.checkpoint && <p className="mist-xz-note">{t.checkpoint}</p>}
        {actions.originalRepairWorkspaceId&&t.restorableOriginalId&&<XiaozhuRestoreOriginal
          key={actions.originalRepairWorkspaceId+':'+t.id+':'+t.version}
          workspaceId={actions.originalRepairWorkspaceId} taskId={t.id} fileId={t.restorableOriginalId}
          onRestored={(signal,item)=>actions.onOriginalRestored?.(t.id,signal,item)}
          onAccessChanged={item=>actions.onOriginalAccessChanged?.(item??{...t,state:'access_changed',contentRestricted:true})}/>}
        {!!produced.length && actions.onOpenFile && <ProducedFiles proposals={produced} onOpen={actions.onOpenFile} />}
        {asking && <Question key={openQuestion?.id} task={t} onAnswer={actions.onAnswer} busy={control?.busy} draft={actions.answerDraft}/>}
        {control?.error&&(active||t.state==='paused')&&<p className="mist-xz-note" role="status">{uiText(control.error)}</p>}
        {control?.answerReceiptRecovered&&!t.contentRestricted&&<p className="mist-xz-note" role="status">
          {uiText(control.answerReceiptRecovered==='text'?'已核对原答复':'已找回附件答复')}</p>}
        {pending.map(p => <ProposalCard key={p.id} proposal={p} onOpen={actions.onProposal} onDecide={actions.onDecide}
          blocked={actions.proposalsBlocked} onRecover={actions.pendingProposalId===p.id?actions.onRecoverProposal:undefined}/>)}
        <div className="mist-xz-acts">
          {control?.answerReceiptPending&&!t.contentRestricted&&actions.onCheckAnswerReceipt&&<Button size="sm" variant="quiet"
            loading={control.answerReceiptChecking} disabled={control.answerReceiptChecking}
            onClick={()=>actions.onCheckAnswerReceipt?.(t.id)}>{uiText(control.answerReceiptPending==='text'?'核对原答复回执':'核对附件回执')}</Button>}
          {active && (progressStale || actions.offerProgressRecheck) && actions.onRecheckProgress && <ProgressRecheck taskId={t.id} onRead={actions.onRecheckProgress} />}
          {missingProposals && actions.onRefreshProposals && <Button size="sm" variant="quiet"
            disabled={actions.refreshingProposals} loading={actions.refreshingProposals}
            onClick={actions.onRefreshProposals}>{uiText('刷新待确认事项')}</Button>}
          {asking && openQuestion && control?.answerQuestionToCheck===openQuestion.id && actions.onCheckAnswer && <Button size="sm"
            variant="quiet" loading={control.busy} disabled={control.busy}
            onClick={()=>actions.onCheckAnswer?.(t,openQuestion.id)}>{uiText('核对回答结果')}</Button>}
          {control?.canCheckStop && actions.onCheckStop && <Button size="sm" variant="quiet"
            loading={control.busy} disabled={control.busy} onClick={()=>actions.onCheckStop?.(t)}>{uiText('核对停止结果')}</Button>}
          {control?.canCheckResume && actions.onCheckResume && <Button size="sm" variant="quiet"
            loading={control.busy} disabled={control.busy} onClick={()=>actions.onCheckResume?.(t)}>{uiText('核对继续结果')}</Button>}
          {!control?.canCheckResume && t.state==='paused' && t.executor==='platform' && t.canControl && actions.onResume && <Button size="sm" variant="ai"
            loading={control?.busy} disabled={control?.busy} onClick={()=>actions.onResume?.(t)}>{uiText('继续任务')}</Button>}
          {actions.onVoiceTask && t.executor==='platform' && t.conversationId && t.canControl && (active || t.state==='paused') &&
            <Button size="sm" variant="quiet" icon={Mic} aria-label={uiText('语音接续')+' '+t.name}
              disabled={control?.busy} onClick={() => actions.onVoiceTask?.(t,openQuestion?.id)}>{uiText('语音接续')}</Button>}
          {active && t.canControl && actions.composerStopTaskId!==t.id && <Button size="sm" variant="quiet" icon={Square}
            aria-label={t.name ? uiText('停止任务')+' '+t.name : undefined}
            disabled={control?.busy} loading={control?.busy} onClick={() => actions.onCancel(t)}>{uiText('停止')}</Button>}
          {done && t.result && <><IconButton size="sm" icon={Copy} label={uiText('复制')} onClick={() => actions.onCopy(t.result)} /><IconButton size="sm" icon={FileText} label={uiText('保存草稿')} onClick={() => actions.onDraft(t)} /></>}
          {retryable && actions.onRetry && <IconButton size="sm" icon={RotateCcw} label={uiText('重新提问')} disabled={actions.retryBlocked} onClick={() => actions.onRetry?.(t)} />}
          {done && t.state === 'succeeded' && <IconButton size="sm" icon={Zap} label={uiText('设为自动规则')} onClick={() => actions.onAutomate(request)} />}
          {done && <time className="mist-xz-time" dateTime={t.updatedAt}>{clock(t.updatedAt || t.createdAt)}</time>}
        </div>
      </XiaozhuTurnShell>
    </div>;
  })}</div>;
}
