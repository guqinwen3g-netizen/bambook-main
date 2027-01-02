/** 小竹页左栏：新对话、待我确认 / 任务 / 自动规则 / 草稿入口，以及按日期分组的历史对话。版式与智能邮箱左栏一致。 */
import React from 'react';
import { FileText, ListChecks, MoreHorizontal, PenLine, Search, ShieldCheck, SquarePen, Trash2, Zap } from 'lucide-react';
import { ActionMenu, Button, Checkbox, Icon, Pill, useToast, type Tone } from '../../../../../components/mist';
import { agentProposalRisk, AGENT_RISK_LABEL, type AgentProposal } from '../../../../../server/src/shared/mistAgentProposals';
import type { AgentTaskView } from '../../../../../server/src/shared/mistAgentTasks';
import type { MistCommand, MistState } from '../../../../../server/src/shared/mistWorkspace';
import { ui, uiText } from '../../../../../services/interfaceLanguage';
import { shiftCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { businessDate, businessNow } from '../../runtime/businessClock';
import { mistApiRequest, useOptionalMistWorkspace } from '../../runtime/workspace';
import { useOptionalMistSession } from '../../runtime/auth';
import type { XiaozhuConversation } from '../../runtime/xiaozhuCowork';
import { BatchProposalConfirmDialog, isBatchConfirmableDraftProposal, pendingProposalConfirmMatches } from '../AgentProposalDialog';
import { formatProposalDisplay } from '../../runtime/agentProposalDisplay';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
import { useImeEnterGuard } from './useImeEnterGuard';

export type AutomationRule = { id: string; name: string; trigger: 'new_mail' | 'new_receipt' | 'due_soon' | 'daily'; time: string; instructions: string; enabled: boolean; version: number; runs: Array<{ at: string; taskId: string; detail: string }>; halted?: { message: string } };
export const TRIGGER_LABEL: Record<AutomationRule['trigger'], string> = { new_mail: '收到新邮件', new_receipt: '收到新到账', due_soon: '订单交期临近', daily: '每天定时' };
const RISK_TONE: Record<string, Tone> = { low: 'neutral', medium: 'warn', high: 'bad' };

export function useAutomationRules(workspaceId: string | undefined, enabled: boolean, reloadKey: unknown) {
  const base = workspaceId ? '/api/mist/workspaces/' + encodeURIComponent(workspaceId) + '/agent-automations' : '';
  const [rules, setRules] = React.useState<AutomationRule[]>([]);
  const seqRef = React.useRef(0);
  const inFlightRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const enabledRef = React.useRef(enabled);
  React.useLayoutEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  const abortRef = React.useRef<AbortController | null>(null);
  const scopeEpochRef = React.useRef(0);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
      scopeEpochRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      inFlightRef.current = 0;
    };
  }, []);

  const runLoad = React.useCallback(async (isCancelled?: () => boolean) => {
    const seq = ++seqRef.current;
    const epoch = scopeEpochRef.current;
    abortRef.current?.abort();
    if (!base || !enabled) {
      abortRef.current = null;
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    inFlightRef.current += 1;
    try {
      const data = (await mistApiRequest(base, { signal: controller.signal })) as { items?: AutomationRule[] };
      if (!mountedRef.current || !enabledRef.current || controller.signal.aborted || isCancelled?.() || seq !== seqRef.current) return;
      setRules(Array.isArray(data?.items) ? data.items : []);
    } catch {
      /* 规则读不到时只少一个计数，不影响对话 */
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (scopeEpochRef.current === epoch) inFlightRef.current = Math.max(0, inFlightRef.current - 1);
    }
  }, [base, enabled]);

  React.useEffect(() => {
    let cancelled = false;
    seqRef.current += 1;
    scopeEpochRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    inFlightRef.current = 0;
    setRules([]);
    if (!base || !enabled) {
      return () => {
        cancelled = true;
        seqRef.current += 1;
        scopeEpochRef.current += 1;
        abortRef.current?.abort();
        abortRef.current = null;
        inFlightRef.current = 0;
      };
    }
    void runLoad(() => cancelled);
    const timer = setInterval(() => {
      if (cancelled || document.visibilityState === 'hidden' || inFlightRef.current > 0) return;
      void runLoad(() => cancelled);
    }, 15_000);
    return () => {
      cancelled = true;
      seqRef.current += 1;
      scopeEpochRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      inFlightRef.current = 0;
      clearInterval(timer);
    };
  }, [base, enabled, reloadKey, runLoad]);

  const reload = React.useCallback(() => runLoad(), [runLoad]);
  return { rules, reload };
}

export function conversationDateBucket(at: string, now: Date = businessNow()) {
  const parsedAt = Date.parse(at);
  if (!Number.isFinite(parsedAt)) return '更早';
  const today = businessDate(now);
  const yesterday = shiftCalendarDay(today, -1);
  const sevenDaysAgo = shiftCalendarDay(today, -6);
  const day = businessDate(new Date(parsedAt));
  return day >= today ? '今天' : day >= yesterday ? '昨天' : day >= sevenDaysAgo ? '近 7 天' : '更早';
}
const bucket = conversationDateBucket;

type Entry = { key: string; icon: typeof ShieldCheck; label: string; count: number; tone?: 'warn'; onClick: () => void };
export type ConversationActions = { onRename: (id: string, title: string) => void; onRemove: (id: string) => void };

/** 就地改名：回车保存，Esc 或失焦取消；空标题恢复默认。 */
export function TitleEditor({ initial, onDone, className }: { initial: string; onDone: (title: string | null) => void; className?: string }) {
  const [value, setValue] = React.useState(initial), done = React.useRef(false);
  const ime = useImeEnterGuard();
  const finish = (title: string | null) => { if (done.current) return; done.current = true; onDone(title); };
  return <input className={'mist-xz-rename' + (className ? ' ' + className : '')} aria-label={uiText('对话标题')} autoFocus value={value} maxLength={60}
    onFocus={e => e.currentTarget.select()} onChange={e => setValue(e.target.value)} onBlur={() => { ime.onBlur(); finish(value.trim() && value.trim() !== initial ? value.trim() : null); }}
    onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
    onKeyDown={e => { if (e.key === 'Enter') { if (ime.isImeEvent(e)) return; e.preventDefault(); finish(value.trim() && value.trim() !== initial ? value.trim() : null); } else if (e.key === 'Escape') { e.preventDefault(); finish(null); } }} />;
}

export function XiaozhuMoreHistory({loading, error, onLoad}: {loading?: boolean; error?: string; onLoad: () => void}) {
  return <>
    {error&&<p className="mist-xz-quiet mist-xz-navempty" role="status">{uiText(error)}</p>}
    <Button size="sm" variant="quiet" className="mist-xz-more" loading={loading} disabled={loading} onClick={onLoad}>{uiText(error?'重试加载更早的对话':'加载更早的对话')}</Button>
  </>;
}

export function XiaozhuNav({ conversations, activeId, onSelect, onNew, confirmCount, runningCount, ruleCount, draftCount, onOpenConfirm, onOpenTasks, onOpenRules, onOpenDrafts, unread = new Set(), renaming, setRenaming, onRename, onRemove, hasMore, onLoadMore, loadingMore, moreError, now = businessNow() }: {
  conversations: XiaozhuConversation[]; activeId: string; onSelect: (id: string) => void; onNew: () => void;
  confirmCount: number; runningCount: number; ruleCount: number; draftCount: number;
  onOpenConfirm: () => void; onOpenTasks: () => void; onOpenRules: () => void; onOpenDrafts: () => void;
  unread?: Set<string>; renaming?: string; setRenaming?: (id: string | undefined) => void; hasMore?: boolean; onLoadMore?: () => void; loadingMore?: boolean; moreError?: string; now?: Date;
} & Partial<ConversationActions>) {
  const workspace = useOptionalMistWorkspace();
  const session = useOptionalMistSession();
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const hiddenNavTokens = React.useMemo(
    () => (workspace?.state ? collectHiddenTextTokens(workspace.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(workspace.state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [workspace?.state, canReadCustomers, canReadSuppliers],
  );
  const maskNavText = React.useCallback(
    (raw?: string | null) => (raw && hiddenNavTokens.length ? replaceHiddenCounterpartyNames(raw, hiddenNavTokens, uiText('已隐藏')) : (raw || '')),
    [hiddenNavTokens],
  );
  const stripNavSearch = React.useCallback(
    (raw?: string | null) => stripHiddenCounterpartyNames(raw, hiddenNavTokens, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [hiddenNavTokens, canReadCustomers, canReadSuppliers],
  );
  const [query, setQuery] = React.useState('');
  const deferredQuery = React.useDeferredValue(query);
  const searchIndex = React.useMemo(
    () => conversations.map(c => ({
      conversation: c,
      haystack: (stripNavSearch(c.title) + '\n' + c.tasks.map(t => stripNavSearch(t.instructions) + '\n' + stripNavSearch(t.result ?? '')).join('\n')).toLowerCase(),
    })),
    [conversations, stripNavSearch],
  );
  const entries: Entry[] = [
    { key: 'confirm', icon: ShieldCheck, label: '待我确认', count: confirmCount, tone: 'warn', onClick: onOpenConfirm },
    { key: 'tasks', icon: ListChecks, label: '任务', count: runningCount, onClick: onOpenTasks },
    { key: 'rules', icon: Zap, label: '自动规则', count: ruleCount, onClick: onOpenRules },
    { key: 'drafts', icon: FileText, label: '草稿', count: draftCount, onClick: onOpenDrafts },
  ];
  const q = deferredQuery.trim().toLowerCase();
  const shown = React.useMemo(
    () => (q ? searchIndex.filter(entry => entry.haystack.includes(q)).map(entry => entry.conversation) : conversations),
    [q, searchIndex, conversations],
  );
  const groups: Array<[string, XiaozhuConversation[]]> = [];
  for (const c of shown) { const b = bucket(c.lastAt, now), last = groups.at(-1); if (last?.[0] === b) last[1].push(c); else groups.push([b, [c]]); }
  return <nav className="mist-xz-nav" aria-label={uiText('小竹')}>
    <Button variant="quiet" icon={SquarePen} className="mist-xz-new" onClick={onNew}>{uiText('新对话')}</Button>
    <div className="mist-xz-navgroup">{entries.map(e => <button key={e.key} type="button" className="mist-xz-navitem" onClick={e.onClick}><Icon icon={e.icon} size="sm" /><span>{uiText(e.label)}</span>{e.count > 0 && <b data-tone={e.tone}>{e.count}</b>}</button>)}</div>
    {(conversations.length > 6 || query.trim() || q) && <label className="mist-xz-search"><Icon icon={Search} size="sm" /><input type="search" aria-label={uiText('搜索对话')} placeholder={uiText('搜索对话')} value={query} onChange={e => setQuery(e.target.value)} /></label>}
    <div className="mist-xz-history">
      {q && !shown.length && <p className="mist-xz-quiet mist-xz-navempty">{uiText(hasMore?'已加载的对话中没有匹配项':'没有匹配的对话')}</p>}
      {groups.map(([label, list]) => <div key={label} className="mist-xz-navgroup"><span className="mist-xz-navlabel">{uiText(label)}</span>
        {list.map(c => {
          const safeTitle = maskNavText(c.title);
          const titleProtected = safeTitle !== (c.title || '');
          return renaming === c.id && onRename && !titleProtected ? <TitleEditor key={c.id} initial={safeTitle} onDone={title => { setRenaming?.(undefined); if (title) onRename(c.id, title); }} />
          : <div key={c.id} className="mist-xz-conv" data-active={c.id === activeId || undefined} data-unread={unread.has(c.id) || undefined}>
            <button type="button" className="mist-xz-navitem" aria-current={c.id === activeId || undefined} title={safeTitle} onClick={() => onSelect(c.id)}><span className="mist-xz-navtitle">{safeTitle}</span>{c.active ? <i className="mist-xz-navdot" aria-label={uiText('办理中')} /> : unread.has(c.id) && <i className="mist-xz-navdot" data-kind="unread" aria-label={uiText('有新回复')} />}</button>
            {onRename && onRemove && <ActionMenu className="mist-xz-conv-menu" icon={MoreHorizontal} label={uiText('对话操作')} items={[...(!titleProtected ? [{ label: '重命名', icon: PenLine, onSelect: () => setRenaming?.(c.id) }] : []), { label: '从列表移除', icon: Trash2, tone: 'bad', onSelect: () => onRemove(c.id) }]} />}
          </div>;
        })}
      </div>)}
      {hasMore && onLoadMore && <XiaozhuMoreHistory loading={loadingMore} error={moreError} onLoad={onLoadMore}/>}
    </div>
  </nav>;
}

/** 「待我确认」抽屉：小竹（含自动规则）留下的待确认事项。 */
export function XiaozhuProposalList({
  proposals,
  onOpen,
  run: runProp,
  state: stateProp,
  currentUserId: userIdProp,
  getRevision: getRevisionProp,
  onBatchDone,
  tasks,
  automationRules,
}: {
  proposals: AgentProposal[];
  onOpen: (id: string) => void;
  run?: (command: MistCommand, options?: { expectedRevision?: number }) => Promise<unknown>;
  state?: MistState | null;
  currentUserId?: string;
  getRevision?: () => number | undefined;
  onBatchDone?: (message: string) => void;
  tasks?: ReadonlyArray<Pick<AgentTaskView, 'id' | 'name' | 'automationId'>>;
  automationRules?: ReadonlyArray<Pick<AutomationRule, 'id' | 'name'>>;
}) {
  const workspace = useOptionalMistWorkspace();
  const session = useOptionalMistSession();
  const toast = useToast();
  const revisionRef = React.useRef<number | undefined>(workspace?.workspace?.revision);
  revisionRef.current = workspace?.workspace?.revision;
  const run = runProp ?? workspace?.run;
  const state = stateProp !== undefined ? stateProp : workspace?.state ?? null;
  const currentUserId = userIdProp ?? session?.user?.id;
  const getRevision = getRevisionProp ?? (() => {
    const live = workspace?.getLiveRevision?.();
    return (typeof live === 'number' && Number.isSafeInteger(live) && live >= 0 ? live : undefined) ?? revisionRef.current;
  });
  const taskById = React.useMemo(() => new Map((tasks ?? []).map(t => [t.id, t])), [tasks]);
  const ruleById = React.useMemo(() => new Map((automationRules ?? []).map(r => [r.id, r])), [automationRules]);
  const hasPermNav = typeof session?.hasPermission === 'function' ? (perm: string) => session.hasPermission(perm) : null;
  const hiddenSourceKeys = React.useMemo(() => new Set(workspace?.workspace?.access?.hidden?.map(section => section.key) ?? []), [workspace?.workspace?.access?.hidden]);
  const sourceCheckOpts = React.useMemo(() => ({
    canReadCustomers: hasPermNav ? hasPermNav('relations:read') : true,
    canReadSuppliers: hasPermNav ? hasPermNav('suppliers:read') : true,
    hiddenKeys: hiddenSourceKeys,
  }), [hasPermNav, hiddenSourceKeys]);
  const hiddenProposalTokens = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers: sourceCheckOpts.canReadCustomers, canReadSuppliers: sourceCheckOpts.canReadSuppliers }, hiddenSideContactData(state, sourceCheckOpts.canReadCustomers, sourceCheckOpts.canReadSuppliers).hiddenTerms) : []),
    [state, sourceCheckOpts.canReadCustomers, sourceCheckOpts.canReadSuppliers],
  );
  const maskProposalSourceText = React.useCallback(
    (raw?: string | null) => (raw && hiddenProposalTokens.length ? replaceHiddenCounterpartyNames(raw, hiddenProposalTokens, uiText('已隐藏')) : (raw || '')),
    [hiddenProposalTokens],
  );
  const sourceLabelOf = (proposal: AgentProposal): string => {
    const task = proposal.taskId ? taskById.get(proposal.taskId) : undefined;
    if (task?.automationId) {
      const ruleName = maskProposalSourceText(ruleById.get(task.automationId)?.name?.trim());
      return ruleName ? ui`自动规则 · ${ruleName}` : uiText('自动规则');
    }
    if (task?.name?.trim()) return ui`来自任务 · ${maskProposalSourceText(task.name.trim())}`;
    if (proposal.agentIdentity?.name?.trim()) return ui`来自 ${maskProposalSourceText(proposal.agentIdentity.name.trim())}`;
    return '';
  };
  const eligible = React.useMemo(
    () => proposals.filter(p => isBatchConfirmableDraftProposal(p, currentUserId, state, sourceCheckOpts)),
    [proposals, currentUserId, state, sourceCheckOpts],
  );
  const eligibleIds = React.useMemo(() => new Set(eligible.map(p => p.id)), [eligible]);
  const batchEnabled = eligible.length >= 2 && typeof run === 'function';
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);
  const [batchOpen, setBatchOpen] = React.useState(false);

  React.useEffect(() => {
    setSelectedIds(prev => {
      const next = prev.filter(id => eligibleIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [eligibleIds]);

  const selectedSet = React.useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedProposals = React.useMemo(
    () => eligible.filter(p => selectedSet.has(p.id)),
    [eligible, selectedSet],
  );
  const allSelected = eligible.length > 0 && selectedProposals.length === eligible.length;
  const toggleOne = (id: string, checked: boolean) => {
    setSelectedIds(prev => checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter(item => item !== id));
  };
  const toggleAll = (checked: boolean) => {
    setSelectedIds(checked ? eligible.map(p => p.id) : []);
  };

  if (!proposals.length) return <p className="mist-xz-quiet">{uiText('没有待确认事项')}</p>;
  return (
    <div className="mist-col" style={{ gap: 10 }}>
      {batchEnabled && (
        <div className="mist-row" style={{ gap: 8, alignItems: 'center', justifyContent: 'space-between' }} data-xiaozhu-batch-bar data-ai-guide="agent-proposal.batch-bar" data-ai-guide-label={uiText('批量确认草稿')}>
          <Checkbox checked={allSelected} onChange={toggleAll} label={uiText('全选草稿')} />
          <Button
            size="sm"
            disabled={!selectedProposals.length || !!workspace?.saving || !!workspace?.pending || !!workspace?.pendingCreate}
            onClick={() => setBatchOpen(true)}
          >
            {ui`批量确认所选草稿 (${selectedProposals.length})`}
          </Button>
        </div>
      )}
      <div className="mist-xz-list">
        {proposals.map(p => {
          const risk = agentProposalRisk(p, state);
          const canBatch = eligibleIds.has(p.id);
          const hasPerm = typeof session?.hasPermission === 'function' ? (perm: string) => session.hasPermission(perm) : null;
          const display = formatProposalDisplay(p, state, {
            canReadCustomers: hasPerm ? hasPerm('relations:read') : true,
            canReadSuppliers: hasPerm ? hasPerm('suppliers:read') : true,
            canReadProcurementPrice: hasPerm ? (hasPerm('procurement:write') || hasPerm('reports:admin')) : true,
            canReadEmails: hasPerm ? hasPerm('emails:read') : true,
            canReadCost: hasPerm ? (hasPerm('sensitive:cost') || hasPerm('pricing:read') || hasPerm('pricing:admin') || hasPerm('reports:admin') || hasPerm('quotations:approve')) : true,
            canReadFabricCost: hasPerm ? (hasPerm('sensitive:cost') || hasPerm('pricing:admin')) : true,
            canReadBomCost: hasPerm ? (hasPerm('sensitive:cost') || hasPerm('bom:write') || hasPerm('bom:admin') || hasPerm('reports:admin')) : true,
            canReadProfit: hasPerm ? hasPerm('sensitive:profit') : true,
            canReadCompanyBank: hasPerm ? hasPerm('vouchers:write') : true,
            canReadSupplierBank: hasPerm ? (hasPerm('invoices:write') || hasPerm('vouchers:read') || hasPerm('vouchers:write')) : true,
          });
          const sourceLabel = sourceLabelOf(p);
          const itemButton = (
            <button type="button" key={!batchEnabled ? p.id : undefined} className="mist-xz-item" style={batchEnabled ? { flex: 1 } : undefined} onClick={() => onOpen(p.id)}>
              <span className="mist-xz-item-t">
                <span>{display.title}</span>
                {sourceLabel && <small className="mist-sub" data-proposal-source style={{ display: 'block', marginTop: 2 }}>{sourceLabel}</small>}
              </span>
              <Pill tone={RISK_TONE[risk]}>{uiText(AGENT_RISK_LABEL[risk])}</Pill>
            </button>
          );
          if (!batchEnabled) return itemButton;
          return (
            <div key={p.id} className="mist-row" style={{ gap: 8, alignItems: 'center' }} data-xiaozhu-proposal-row={p.id}>
              <Checkbox
                checked={canBatch && selectedSet.has(p.id)}
                disabled={!canBatch}
                onChange={checked => canBatch && toggleOne(p.id, checked)}
                label={<span className="mist-sr-only">{canBatch ? ui`选择 ${display.title}` : ui`不可批量确认 ${display.title}`}</span>}
              />
              {itemButton}
            </div>
          );
        })}
      </div>
      {typeof run === 'function' && (
        <BatchProposalConfirmDialog
          open={batchOpen}
          proposals={selectedProposals}
          state={state}
          busy={!!workspace?.saving || !!workspace?.pending || !!workspace?.pendingCreate}
          onClose={() => setBatchOpen(false)}
          run={run}
          getRevision={getRevision}
          onDone={(message, confirmedIds) => {
            const doneSet = new Set(confirmedIds);
            setSelectedIds(prev => prev.filter(id => !doneSet.has(id)));
            toast(message);
            window.dispatchEvent(new Event('bambook:agent-task-update'));
            onBatchDone?.(message);
          }}
          onPartialFailure={confirmedIds => {
            if (!confirmedIds.length) return;
            const doneSet = new Set(confirmedIds);
            setSelectedIds(prev => prev.filter(id => !doneSet.has(id)));
            window.dispatchEvent(new Event('bambook:agent-task-update'));
          }}
          onRecoverOriginal={workspace?.recover ? async (proposalId: string) => {
            if (!pendingProposalConfirmMatches(workspace.pending, proposalId)) return false;
            const pendingRequestId = workspace.pending?.requestId;
            if (!pendingRequestId) return false;
            const receipt = await workspace.recover({ requestId: pendingRequestId, receiptOnly: true });
            return !!receipt && receipt.requestId === pendingRequestId;
          } : undefined}
        />
      )}
    </div>
  );
}
