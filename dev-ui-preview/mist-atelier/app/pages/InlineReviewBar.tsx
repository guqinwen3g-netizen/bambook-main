import React from 'react';
import { Check, CornerUpLeft } from 'lucide-react';
import { Banner, Button, Dialog, Field, KeyValue, Pill, SignaturePad, TextArea, type SignatureValue } from '../../../../components/mist';
import { interfaceLocale, localizedPageTitle, uiText } from '../../../../services/interfaceLanguage';
import { useOptionalMistSession } from '../runtime/auth';
import { useOptionalMistReviews, type MistReview } from '../runtime/reviews';
import { useMistWorkspace } from '../runtime/workspace';
import { useUnsavedGuard } from './modules/useUnsavedGuard';

export type InlineReviewBarProps = {
  entityId?: string;
  entityIds?: string[];
  kinds?: MistReview['kind'][];
  taskId?: string;
  compact?: boolean;
  onDecided?: (task: MistReview, decision: 'approved' | 'rejected') => void;
};

function formatSubmittedAt(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  return date.toLocaleString(interfaceLocale(), {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function matchesEntity(task: MistReview, candidate: string): boolean {
  if (!candidate) return false;
  return task.entityId === candidate || task.entityId.startsWith(candidate + '#') || task.target?.id === candidate;
}

export function matchingPendingReviews(
  rows: readonly MistReview[],
  options: {
    workspaceId?: string;
    entityId?: string;
    entityIds?: readonly string[];
    kinds?: readonly MistReview['kind'][];
    taskId?: string;
  },
): MistReview[] {
  const ids = [
    ...(options.entityId ? [options.entityId] : []),
    ...(options.entityIds || []),
  ].filter(Boolean);
  if (!options.taskId && !ids.length) return [];
  return rows.filter(row => {
    if (row.status !== 'pending' || !row.canDecide || row.local) return false;
    if (options.workspaceId && row.workspaceId !== options.workspaceId) return false;
    if (options.kinds?.length && !options.kinds.includes(row.kind)) return false;
    if (options.taskId && row.id !== options.taskId) return false;
    if (ids.length && !ids.some(id => matchesEntity(row, id))) return false;
    return true;
  });
}

export function InlineReviewBar({ entityId, entityIds, kinds, taskId, compact = false, onDecided }: InlineReviewBarProps) {
  const reviews = useOptionalMistReviews();
  const workspace = useMistWorkspace();
  const session = useOptionalMistSession();
  const [active, setActive] = React.useState<{ task: MistReview; decision: 'approved' | 'rejected' } | null>(null);
  const [note, setNote] = React.useState('');
  const [localError, setLocalError] = React.useState('');
  const [signature, setSignature] = React.useState<SignatureValue | null>(null);
  const [signKey, setSignKey] = React.useState(0);
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const activeTaskKey = active ? `${active.task.workspaceId}|${active.task.id}|${active.decision}` : '';
  const activeTaskKeyRef = React.useRef(activeTaskKey);
  activeTaskKeyRef.current = activeTaskKey;
  const current = workspace.workspace;
  const reviewDirty = Boolean(active && (note.trim().length > 0 || signature !== null));
  const unsaved = useUnsavedGuard({ dirty: reviewDirty });

  const me = session?.user?.id ?? '';
  const state = workspace.state;

  const pendingTasks = React.useMemo(() => {
    if (!reviews || !reviews.loaded || reviews.readError) return [];
    return matchingPendingReviews(reviews.rows, {
      workspaceId: current?.id,
      entityId,
      entityIds,
      kinds,
      taskId,
    });
  }, [reviews, current?.id, entityId, entityIds?.join('|'), kinds?.join('|'), taskId]);

  React.useEffect(() => {
    if (!active) return;
    const stillPending = pendingTasks.some(item => item.id === active.task.id && item.workspaceId === active.task.workspaceId);
    if (!stillPending && !reviews?.busy) setActive(null);
  }, [active, pendingTasks, reviews?.busy]);

  if (!reviews || !pendingTasks.length) return null;

  const requesterName = (task: MistReview) => {
    if (task.requesterId === me) return uiText('我');
    const member = state?.members?.find(item => item.userId === task.requesterId)?.name;
    if (member) return member;
    if (current && task.workspaceId === current.id && current.ownerId === task.requesterId) return uiText('公司所有者');
    return uiText('其他成员');
  };

  const openDialog = (task: MistReview, decision: 'approved' | 'rejected') => {
    reviews.clearError();
    setNote('');
    setLocalError('');
    setSignature(null);
    setSignKey(previous => previous + 1);
    setActive({ task, decision });
  };

  const closeDialog = () => {
    if (reviews.busy) return;
    unsaved.guard(() => {
      setActive(null);
      setLocalError('');
    });
  };

  const submitDecision = async () => {
    if (!active || reviews.busy) return;
    const { task, decision } = active;
    const trimmed = note.trim();
    if (decision === 'rejected' && !trimmed) {
      setLocalError('请填写退回理由。');
      return;
    }
    if (trimmed.length > 4000) {
      setLocalError('审批意见不能超过 4000 字。');
      return;
    }
    const needsSignature = decision === 'approved' && !!task.signatureRequired;
    if (needsSignature && !signature) {
      setLocalError('请先手写签字。');
      return;
    }
    setLocalError('');
    const keyAtSubmit = `${task.workspaceId}|${task.id}|${decision}`;
    const effectiveNote = decision === 'approved' ? (trimmed || '同意') : trimmed;
    unsaved.release();
    const ok = await reviews.decide(
      task,
      decision,
      effectiveNote,
      needsSignature && signature ? { svg: signature.svg } : undefined,
    );
    if (!mountedRef.current || activeTaskKeyRef.current !== keyAtSubmit) return;
    if (ok) {
      setActive(null);
      setNote('');
      setSignature(null);
      setSignKey(previous => previous + 1);
      onDecided?.(task, decision);
    } else {
      unsaved.restore();
    }
  };

  const intentBlocked = !!reviews.intent && !reviews.busy;

  return (
    <div
      className={compact ? 'mist-col' : 'mist-col mist-section'}
      style={{ gap: 8 }}
      data-inline-review-bar
      data-ai-guide="order-detail.approval-bar"
      data-ai-guide-label={uiText('原地审批')}
    >
      {pendingTasks.map(task => {
        const rolePill = task.queueRole === 'escalated'
          ? <Pill tone="accent">{uiText('已提级')}</Pill>
          : task.queueRole === 'overdue_escalated'
            ? <Pill tone="warn">{uiText('超 24h 提级')}</Pill>
            : task.queueRole === 'higher_standby'
              ? <Pill tone="neutral">{uiText('可主动审批')}</Pill>
              : null;
        return (
          <Banner
            key={`${task.workspaceId}|${task.id}`}
            variant="status"
            tone="warn"
            title={
              <span className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }} data-inline-review-task={task.id}>
                <span>{localizedPageTitle(task.title)}</span>
                {rolePill}
              </span>
            }
            actions={
              <span className="mist-row" style={{ gap: 6 }}>
                <Button
                  size="sm"
                  variant="primary"
                  icon={Check}
                  disabled={reviews.busy || intentBlocked}
                  onClick={() => openDialog(task, 'approved')}
                >
                  {uiText('批准')}
                </Button>
                <Button
                  size="sm"
                  icon={CornerUpLeft}
                  disabled={reviews.busy || intentBlocked}
                  onClick={() => openDialog(task, 'rejected')}
                >
                  {uiText('退回')}
                </Button>
              </span>
            }
          >
            <span>
              {uiText('申请人：')}{requesterName(task)}{' · '}{formatSubmittedAt(task.submittedAt)}
              {intentBlocked ? ` · ${uiText('有待核对的审批请求，请先在审批与放行页核对')}` : ''}
            </span>
          </Banner>
        );
      })}
      <Dialog
        open={!!active}
        onClose={closeDialog}
        width={560}
        title={uiText(active?.decision === 'rejected' ? '退回审批' : '批准审批')}
        description={active ? localizedPageTitle(active.task.title) : undefined}
        footer={
          <>
            <Button disabled={reviews.busy} onClick={closeDialog}>{uiText('取消')}</Button>
            <Button
              variant={active?.decision === 'rejected' ? 'danger' : 'primary'}
              loading={reviews.busy}
              disabled={reviews.busy || intentBlocked}
              onClick={() => void submitDecision()}
            >
              {uiText(active?.decision === 'rejected' ? '确认退回' : '确认批准')}
            </Button>
          </>
        }
      >
        {active && (
          <div className="mist-col" style={{ gap: 12 }} data-inline-review-dialog={active.task.id}>
            {active.task.details.length > 0 && (
              <KeyValue items={active.task.details.slice(0, 6)} />
            )}
            <Field
              label={uiText(active.decision === 'rejected' ? '退回理由' : '审批意见（选填）')}
              required={active.decision === 'rejected'}
            >
              <TextArea
                aria-label={uiText(active.decision === 'rejected' ? '退回理由' : '审批意见')}
                rows={3}
                maxLength={4000}
                value={note}
                disabled={reviews.busy}
                onChange={event => setNote(event.target.value)}
              />
            </Field>
            {active.decision === 'approved' && active.task.signatureRequired && (
              <Field label={uiText('批准签字')} required group>
                <SignaturePad
                  key={signKey}
                  ariaLabel="批准签字"
                  disabled={reviews.busy}
                  onChange={setSignature}
                />
              </Field>
            )}
            {localError && <Banner variant="notice" tone="bad" title={uiText('还不能保存决定')}>{uiText(localError)}</Banner>}
            {!localError && reviews.error && <Banner variant="notice" tone="bad" title={uiText('审批未完成')}>{reviews.error}</Banner>}
          </div>
        )}
      </Dialog>
      {unsaved.dialog}
    </div>
  );
}
