import React from 'react';
import { Sparkles } from 'lucide-react';
import { Banner, Button, Checkbox, Dialog, Drawer, Field, FormGrid, Pill, Select, TextArea, TextInput, TextLink, useToast } from '../../../../../components/mist';
import { EMAIL_CATEGORIES, type EmailAnalysis } from '../../../../../server/src/shared/mistEmailReview';
import { EMAIL_LINK_LABEL, emailLinkTarget, type EmailMessage, type EmailLink } from '../../../../../server/src/shared/mistEmail';
import type { MistCommand, MistState } from '../../../../../server/src/shared/mistWorkspace';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { handoffToFreshXiaozhuConversation, stableAssistantStorageScope, useAssistantConversation } from '../../runtime/assistantConversation';
import { useNav } from '../../nav';
import { ui, uiText } from '../../../../../services/interfaceLanguage';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { collectHiddenCounterpartyNames, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData, messageTouchesHiddenSide } from '../ConfirmationEmailPicker';
import { DetailBlock, shortWhen } from './pageKit';
import { XiaozhuLink } from './XiaozhuLink';
import { FailureNotice } from '../../runtime/FailureNotice';
import { useUnsavedGuard } from './useUnsavedGuard';
import { isRevisionConflictError, maxValidRevision } from './useRevisionLock';

type Exec = (command: MistCommand, done?: string, expectedRevision?: number) => Promise<unknown>;
const validRevision = (revision: unknown): number | undefined => typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
const keyOf = (l: EmailLink) => l.kind + ':' + l.id;
export type ExecFailureSnapshot = { seq: number; message: string; conflict?: boolean; refreshedRevision?: number };
export function MailReviewPanel({ message: m, state, can, locked, canOpenLinkTarget, getLastExecFailure, exec, onOpen }: { message: EmailMessage; state: MistState; can: boolean; locked: boolean; canOpenLinkTarget?: (kind: EmailLink['kind'], view: string) => boolean; getLastExecFailure?: () => ExecFailureSnapshot; exec: Exec; onOpen: (view: string, id: string) => void }) {
  const { mail, workspace, pending, pendingCreate, getLiveRevision } = useMistWorkspace(), session = useMistSession(), toast = useToast(), { go } = useNav();
  const hasPending = Boolean(pending || pendingCreate);
  const aiStorageScope = stableAssistantStorageScope(session.user?.id != null ? String(session.user.id) : '', workspace?.id);
  const conversation = useAssistantConversation(session.sessionKey + ':' + (workspace?.id ?? ''), aiStorageScope);
  const [consent, setConsent] = React.useState(false), [editing, setEditing] = React.useState(false), [busy, setBusy] = React.useState(false), [analyzing, setAnalyzing] = React.useState(false), [failure, setFailure] = React.useState('');
  const [ephemeralPreview, setEphemeralPreview] = React.useState(false);
  const [reviewFailure, setReviewFailure] = React.useState('');
  const [handlingFailure, setHandlingFailure] = React.useState('');
  const [submitFailure, setSubmitFailure] = React.useState('');
  const captureExecFailure = (beforeSeq: number | undefined, fallback: string) => {
    const latest = getLastExecFailure?.();
    if (beforeSeq !== undefined && latest && latest.seq > beforeSeq && latest.message) return latest.message;
    return fallback;
  };
  const [editingAnalysis, setEditingAnalysis] = React.useState<EmailAnalysis | null>(null);
  const [category, setCategory] = React.useState('其他'), [values, setValues] = React.useState<Record<string, string>>({}), [picked, setPicked] = React.useState<string[]>([]), [note, setNote] = React.useState(''), [target, setTarget] = React.useState('');
  const [handling, setHandling] = React.useState<string | null>(null), [outcome, setOutcome] = React.useState<'handled' | 'not_applicable'>('handled'), [handlingNote, setHandlingNote] = React.useState('');
  const generation = React.useRef(0);
  const busyRef = React.useRef(false);
  const analyzeControllerRef = React.useRef<AbortController | null>(null);
  const initialReviewRef = React.useRef<string | null>(null);
  const reviewRevisionRef = React.useRef<number | undefined>(undefined);
  const submitRevisionRef = React.useRef<number | undefined>(undefined);
  const handlingRevisionRef = React.useRef<number | undefined>(undefined);
  const panelScopeKey = JSON.stringify([m.id, session.sessionKey ?? '', session.user?.id ?? '', workspace?.id ?? '']);
  const activePanelScopeRef = React.useRef(panelScopeKey);
  const lastReceiptRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const liveRevision = () => {
    if (activePanelScopeRef.current !== panelScopeKey) {
      return validRevision(getLiveRevision?.()) ?? validRevision(workspace?.revision);
    }
    const fromWorkspace = maxValidRevision(getLiveRevision?.(), workspace?.revision);
    const fromReceipt = lastReceiptRevisionRef.current;
    const candidate = fromWorkspace !== undefined && fromReceipt !== undefined
      ? Math.max(fromWorkspace, fromReceipt)
      : (fromReceipt ?? fromWorkspace);
    const consumed = consumedRevisionRef.current;
    if (candidate !== undefined && consumed !== undefined && candidate <= consumed) return undefined;
    return candidate;
  };
  const didExecConflict = (beforeSeq: number | undefined): number | undefined | null => {
    const latest = getLastExecFailure?.();
    if (beforeSeq !== undefined && latest && latest.seq > beforeSeq && latest.conflict) {
      return maxValidRevision(latest.refreshedRevision, getLiveRevision?.(), workspace?.revision);
    }
    return null;
  };
  const noteReceiptRevision = (result: unknown, usedRevision?: number) => {
    const rev = validRevision((result as { revision?: unknown } | null)?.revision);
    if (rev !== undefined) {
      lastReceiptRevisionRef.current = lastReceiptRevisionRef.current === undefined
        ? rev
        : Math.max(lastReceiptRevisionRef.current, rev);
      return;
    }
    const base = usedRevision ?? liveRevision();
    if (base !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined
        ? base
        : Math.max(consumedRevisionRef.current, base);
    }
  };
  const runExec = (command: MistCommand, done: string, expectedRevision: number | undefined) =>
    expectedRevision !== undefined ? exec(command, done, expectedRevision) : exec(command, done);
  const reviewSnapshot = React.useMemo(() => stableJson({ category, values, picked: [...picked].sort(), note }), [category, values, picked, note]);
  const reviewDirty = can && !hasPending && m.folder !== 'trash' && editing && initialReviewRef.current !== null && reviewSnapshot !== initialReviewRef.current;
  const unsaved = useUnsavedGuard({ dirty: reviewDirty });
  React.useEffect(() => {
    if (!can && !busy && !busyRef.current) {
      initialReviewRef.current = null;
      reviewRevisionRef.current = undefined;
      handlingRevisionRef.current = undefined;
      unsaved.release();
      setEditing(false);
      setHandling(null);
    }
  }, [can, busy, unsaved.release]);
  React.useLayoutEffect(() => {
    if (activePanelScopeRef.current !== panelScopeKey) {
      activePanelScopeRef.current = panelScopeKey;
      reviewRevisionRef.current = undefined;
      submitRevisionRef.current = undefined;
      handlingRevisionRef.current = undefined;
      lastReceiptRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
    }
  }, [panelScopeKey]);
  React.useEffect(() => {
    generation.current++;
    analyzeControllerRef.current?.abort();
    analyzeControllerRef.current = null;
    busyRef.current = false;
    initialReviewRef.current = null;
    reviewRevisionRef.current = undefined;
    submitRevisionRef.current = undefined;
    handlingRevisionRef.current = undefined;
    lastReceiptRevisionRef.current = undefined;
    consumedRevisionRef.current = undefined;
    setConsent(false);
    setEditing(false);
    setEditingAnalysis(null);
    setCategory('其他');
    setValues({});
    setPicked([]);
    setNote('');
    setFailure('');
    setEphemeralPreview(false);
    setReviewFailure('');
    setHandlingFailure('');
    setSubmitFailure('');
    setBusy(false);
    setAnalyzing(false);
    setTarget('');
    setHandling(null);
    setOutcome('handled');
    setHandlingNote('');
    return () => {
      generation.current++;
      analyzeControllerRef.current?.abort();
      analyzeControllerRef.current = null;
      busyRef.current = false;
    };
  }, [m.id, session.user?.id, workspace?.id]);
  const analysis = m.analysis, review = m.extractionReview, reviewed = !!review && review.analysisId === analysis?.id;
  const account = (state.email?.accounts || []).find(a => a.id === m.accountId);
  const isSharedOrForeign = !m.example && Boolean(account) && (account!.kind === 'shared' || !account!.ownerId || account!.ownerId !== session.user?.id);
  const canReadQuoteCost = session.hasPermission('pricing:read') || session.hasPermission('reports:admin') || session.hasPermission('quotations:approve') || session.hasPermission('sensitive:cost');
  const canReadProcPrice = session.hasPermission('procurement:write') || session.hasPermission('reports:admin');
  const canReadCustomers = typeof session.hasPermission === 'function' ? session.hasPermission('relations:read') : true;
  const canReadSuppliers = typeof session.hasPermission === 'function' ? session.hasPermission('suppliers:read') : true;
  const hiddenSide = React.useMemo(
    () => hiddenSideContactData(state, canReadCustomers, canReadSuppliers),
    [state, canReadCustomers, canReadSuppliers],
  );
  const hiddenMailNames = React.useMemo(() => {
    const base = collectHiddenCounterpartyNames(state, { canReadCustomers, canReadSuppliers });
    return [...new Set([...base, ...hiddenSide.hiddenTerms])].sort((a, b) => b.length - a.length);
  }, [state, canReadCustomers, canReadSuppliers, hiddenSide]);
  const maskMailText = (raw?: string | null) => (raw && hiddenMailNames.length ? replaceHiddenCounterpartyNames(raw, hiddenMailNames) : raw || '');
  const hasHiddenMailText = (raw?: string | null) => Boolean(raw && hiddenMailNames.length && maskMailText(raw) !== raw);
  const touchesHiddenSide = messageTouchesHiddenSide(state, m, canReadCustomers, canReadSuppliers, hiddenSide);
  const analysisHasHidden = Boolean(
    touchesHiddenSide
    || hasHiddenMailText(m.subject)
    || hasHiddenMailText(analysis?.summary)
    || analysis?.fields.some(f => hasHiddenMailText(f.field) || hasHiddenMailText(f.value) || hasHiddenMailText(f.quote))
    || analysis?.warnings.some(w => hasHiddenMailText(w))
    || m.extracted.some(f => hasHiddenMailText(f.field) || hasHiddenMailText(f.value))
    || hasHiddenMailText(review?.note)
    || review?.fields.some(f => hasHiddenMailText(f.field) || hasHiddenMailText(f.value) || hasHiddenMailText(f.quote)),
  );
  const contentMasked = Boolean((m as EmailMessage & { contentMasked?: boolean }).contentMasked);
  const maskedReadOnly = ephemeralPreview || contentMasked || analysisHasHidden || (isSharedOrForeign && (!canReadQuoteCost || !canReadProcPrice || !canReadCustomers || !canReadSuppliers));
  React.useEffect(() => {
    if (maskedReadOnly && editing && !busy && !busyRef.current) {
      initialReviewRef.current = null;
      reviewRevisionRef.current = undefined;
      unsaved.release();
      setEditing(false);
    }
  }, [maskedReadOnly, editing, busy, unsaved.release]);
  const trimmedSubject = maskMailText(m.subject || '').trim();
  const shortSubject = trimmedSubject.length > 80 ? `${trimmedSubject.slice(0, 79)}…` : trimmedSubject;
  const showSubmitPicker = (reviewed || m.example) && m.extracted.length > 0 && can;
  React.useEffect(() => { if (!showSubmitPicker) setSubmitFailure(''); }, [showSubmitPicker]);
  const disabled = locked || busy || !can || m.folder === 'trash';
  const handlingDirty = Boolean(handling && can && m.folder !== 'trash' && !locked && !busy && (handlingNote.trim() !== '' || outcome !== 'handled'));
  const handlingUnsaved = useUnsavedGuard({ dirty: handlingDirty });
  const handlingReleaseRef = React.useRef(handlingUnsaved.release);
  handlingReleaseRef.current = handlingUnsaved.release;
  React.useEffect(() => {
    if ((!can || m.folder === 'trash') && !busy && !busyRef.current && !locked) {
      if (editing) {
        initialReviewRef.current = null;
        reviewRevisionRef.current = undefined;
        unsaved.release();
        setEditing(false);
      }
      if (handling) {
        handlingRevisionRef.current = undefined;
        handlingReleaseRef.current();
        setHandling(null);
      }
    }
  }, [can, m.folder, busy, locked, editing, handling, unsaved.release]);
  const disabledReason = m.folder === 'trash' ? '回收站邮件不可操作' : !can ? '无操作权限' : busy ? '正在处理' : locked ? '操作暂不可用，请稍候' : '';
  const cancelAnalyze = () => {
    const ctrl = analyzeControllerRef.current;
    if (!ctrl) return;
    generation.current++;
    analyzeControllerRef.current = null;
    ctrl.abort();
    busyRef.current = false;
    setAnalyzing(false);
    setBusy(false);
    setFailure('');
  };
  const canAiChat = session.hasPermission('ai:chat');
  React.useEffect(() => {
    if (!canAiChat || !can) setConsent(false);
  }, [canAiChat, can]);
  const analyze = async () => {
    if (busyRef.current || locked || !can || !canAiChat || m.folder === 'trash') return;
    const epoch = generation.current;
    const usedRevision = liveRevision();
    const controller = new AbortController();
    analyzeControllerRef.current?.abort();
    analyzeControllerRef.current = controller;
    busyRef.current = true;
    setConsent(false); setBusy(true); setAnalyzing(true); setFailure(''); setEphemeralPreview(false);
    try {
      if (!mail) throw new Error('邮件服务不可用');
      const result = await mail({ kind: 'analyze', messageId: m.id, consent: true }, { signal: controller.signal });
      if (epoch === generation.current && !controller.signal.aborted) {
        if (result?.persisted === false) {
          setEphemeralPreview(true);
        } else {
          noteReceiptRevision(result, usedRevision);
        }
        submitRevisionRef.current = undefined; setSubmitFailure(''); setTarget('');
      }
    }
    catch (e) {
      if (epoch === generation.current && !controller.signal.aborted) {
        setFailure(e instanceof Error ? e.message : '整理失败，请重试');
      }
    }
    finally {
      const isCurrentController = analyzeControllerRef.current === controller;
      if (isCurrentController) analyzeControllerRef.current = null;
      if (epoch === generation.current && isCurrentController) { busyRef.current = false; setAnalyzing(false); setBusy(false); }
    }
  };
  const askXiaozhuAttachments = () => {
    const names = m.attachments.map(a => maskMailText(a.name)).filter(Boolean).slice(0, 5).join('、');
    const attachmentPart = names ? `（${names}）` : '';
    handoffToFreshXiaozhuConversation({
      conversation,
      storageScope: aiStorageScope,
      question: ui`帮我核对邮件「${shortSubject}」的附件${attachmentPart}内容。`,
      go,
    });
  };
  const openReview = () => {
    if (!analysis || maskedReadOnly) return;
    const fields = reviewed ? review!.fields : analysis.fields;
    const nextCategory = reviewed ? review!.category : analysis.category;
    const nextValues = Object.fromEntries(analysis.fields.map(f => [f.id, fields.find(v => v.id === f.id)?.value ?? f.value]));
    const nextPicked = fields.map(f => f.id);
    const nextNote = reviewed ? review!.note : '';
    initialReviewRef.current = stableJson({ category: nextCategory, values: nextValues, picked: [...nextPicked].sort(), note: nextNote });
    reviewRevisionRef.current = liveRevision();
    setEditingAnalysis(analysis);
    setCategory(nextCategory);
    setValues(nextValues);
    setPicked(nextPicked);
    setNote(nextNote);
    setReviewFailure('');
    setEditing(true);
  };
  const closeReviewDrawer = () => { if (busyRef.current) return; unsaved.guard(() => { initialReviewRef.current = null; reviewRevisionRef.current = undefined; setReviewFailure(''); setEditing(false); }); };
  const closeHandlingDialog = () => { if (busyRef.current) return; handlingUnsaved.guard(() => { handlingRevisionRef.current = undefined; setHandlingFailure(''); setHandling(null); }); };
  const save = async () => {
    if (!editingAnalysis || busyRef.current || locked || !can || maskedReadOnly || m.folder === 'trash') return;
    const epoch = generation.current;
    const usedRevision = reviewRevisionRef.current;
    const failureSeqBefore = getLastExecFailure?.().seq;
    busyRef.current = true;
    setBusy(true);
    setReviewFailure('');
    unsaved.release();
    try {
      const result = await runExec({ type: 'email.extraction.review', payload: { id: m.id, analysisId: editingAnalysis.id, category, fields: picked.map(id => ({ id, value: values[id] })), note } }, '已保存复核结果', usedRevision);
      if (epoch !== generation.current) return;
      if (result) { noteReceiptRevision(result, usedRevision); initialReviewRef.current = null; reviewRevisionRef.current = undefined; submitRevisionRef.current = undefined; setReviewFailure(''); setSubmitFailure(''); setTarget(''); setEditing(false); }
      else {
        const refreshed = didExecConflict(failureSeqBefore);
        if (refreshed !== null) {
          consumedRevisionRef.current = undefined;
          if (refreshed !== undefined) reviewRevisionRef.current = refreshed;
        }
        unsaved.restore();
        setReviewFailure(captureExecFailure(failureSeqBefore, '复核结果未保存'));
      }
    } catch (problem) {
      if (epoch === generation.current) {
        if (isRevisionConflictError(problem)) {
          consumedRevisionRef.current = undefined;
          const refreshed = maxValidRevision(getLiveRevision?.(), liveRevision());
          if (refreshed !== undefined) reviewRevisionRef.current = refreshed;
        }
        const message = problem instanceof Error ? problem.message : '复核结果未保存';
        unsaved.restore();
        setReviewFailure(message);
        toast(message, 'bad');
      }
    } finally {
      if (epoch === generation.current) { busyRef.current = false; setBusy(false); }
    }
  };
  const linkVisibility = {
    canReadCustomers,
    canReadSuppliers,
  };
  const options = m.links.filter(l => emailLinkTarget(state, l, linkVisibility) && !m.submissions.some(s => keyOf(s.link) === keyOf(l) && (!review || s.review?.id === review.id)));
  const submit = async () => {
    const link = options.find(l => keyOf(l) === target);
    if (!link || busyRef.current || locked || !can || m.folder === 'trash') return;
    const epoch = generation.current;
    const usedRevision = submitRevisionRef.current;
    const failureSeqBefore = getLastExecFailure?.().seq;
    busyRef.current = true;
    setBusy(true);
    setSubmitFailure('');
    try {
      const result = await runExec({ type: 'email.submitExtraction', payload: { id: m.id, link } }, '已交业务负责人处理', usedRevision);
      if (epoch !== generation.current) return;
      if (result) { noteReceiptRevision(result, usedRevision); submitRevisionRef.current = undefined; setSubmitFailure(''); setTarget(''); }
      else {
        const refreshed = didExecConflict(failureSeqBefore);
        if (refreshed !== null) {
          consumedRevisionRef.current = undefined;
          if (refreshed !== undefined) submitRevisionRef.current = refreshed;
        }
        setSubmitFailure(captureExecFailure(failureSeqBefore, '提交未完成，请重试'));
      }
    } catch (problem) {
      if (epoch === generation.current) {
        if (isRevisionConflictError(problem)) {
          consumedRevisionRef.current = undefined;
          const refreshed = maxValidRevision(getLiveRevision?.(), liveRevision());
          if (refreshed !== undefined) submitRevisionRef.current = refreshed;
        }
        const message = problem instanceof Error ? problem.message : '提交未完成，请重试';
        setSubmitFailure(message);
        toast(message, 'bad');
      }
    } finally {
      if (epoch === generation.current) { busyRef.current = false; setBusy(false); }
    }
  };
  const resolve = async () => {
    if (!handling || busyRef.current || locked || !can || m.folder === 'trash') return;
    const epoch = generation.current;
    const usedRevision = handlingRevisionRef.current;
    const failureSeqBefore = getLastExecFailure?.().seq;
    busyRef.current = true;
    setBusy(true);
    setHandlingFailure('');
    handlingUnsaved.release();
    try {
      const result = await runExec({ type: 'email.extraction.resolve', payload: { id: m.id, taskId: handling, outcome, note: handlingNote } }, '已记录处理结果', usedRevision);
      if (epoch !== generation.current) return;
      if (result) { noteReceiptRevision(result, usedRevision); handlingRevisionRef.current = undefined; setHandlingFailure(''); if (target) submitRevisionRef.current = liveRevision(); setHandling(null); }
      else {
        const refreshed = didExecConflict(failureSeqBefore);
        if (refreshed !== null) {
          consumedRevisionRef.current = undefined;
          if (refreshed !== undefined) handlingRevisionRef.current = refreshed;
        }
        handlingUnsaved.restore();
        setHandlingFailure(captureExecFailure(failureSeqBefore, '处理结果未保存'));
      }
    } catch (problem) {
      if (epoch === generation.current) {
        if (isRevisionConflictError(problem)) {
          consumedRevisionRef.current = undefined;
          const refreshed = maxValidRevision(getLiveRevision?.(), liveRevision());
          if (refreshed !== undefined) handlingRevisionRef.current = refreshed;
        }
        const message = problem instanceof Error ? problem.message : '处理结果未保存';
        handlingUnsaved.restore();
        setHandlingFailure(message);
        toast(message, 'bad');
      }
    } finally {
      if (epoch === generation.current) { busyRef.current = false; setBusy(false); }
    }
  };
  const submitReason = disabledReason || (!target ? '请先选择已关联对象' : '');
  const saveReviewReason = disabledReason || (picked.some(id => !values[id]?.trim()) ? '请填写已勾选字段的值' : '');
  const resolveReason = disabledReason || (!handlingNote.trim() ? '请填写处理说明' : '');
  return <DetailBlock title={uiText('分类与抽取')} aside={<Pill tone={reviewed ? 'ok' : analysis ? 'ai' : 'neutral'}>{uiText(reviewed ? '已复核' : analysis ? '待复核' : '未整理')}</Pill>}>
    {failure && <FailureNotice title="整理未完成" detail={failure} retry={!disabled && session.hasPermission('ai:chat') ? () => void analyze() : undefined} />}
    {analysis ? <>
      <p className="mist-sub">{maskMailText(analysis.summary)}</p>
      {maskedReadOnly && <Banner tone="warn" title={uiText('脱敏只读预览')}>{uiText('该邮件含受限成本、采购价或往来方信息，仅展示脱敏预览，需完整权限后才可覆写或保存复核。')}</Banner>}
      {(analysis.attachmentCount > 0 || analysis.truncated) && <Banner tone="warn" title={uiText(analysis.truncated ? '仅整理了部分正文' : '附件未参与整理')}>{analysis.truncated ? uiText('请核对完整原文及附件。') : ui`请另行核对 ${analysis.attachmentCount} 份附件。`}</Banner>}
      {reviewed ? <>
        <div className="mist-row"><Pill>{uiText(review!.category)}</Pill></div>
        {review!.fields.map(f => <div className="mist-col" key={f.id}><strong className="mist-cell-strong">{maskMailText(f.field)} · {maskMailText(f.value)}</strong><span className="mist-sub">{maskMailText(f.quote)}</span>{f.corrected && <Pill>{uiText('人工修订')}</Pill>}</div>)}
        {review!.note && <span className="mist-sub">{maskMailText(review!.note)}</span>}<span className="mist-note">{review!.actor} · {shortWhen(review!.at)}</span>
      </> : <>{analysis.fields.map(f => <div className="mist-col" key={f.id}><span>{maskMailText(f.field)} · {maskMailText(f.value)}</span><span className="mist-sub">{maskMailText(f.quote)}</span></div>)}{!analysis.fields.length && <span className="mist-sub">{uiText('未找到可提取的明确字段')}</span>}</>}
      {analysis.warnings.map((warning, i) => <Banner key={i} tone="warn" preserveTitle title={maskMailText(warning)} />)}
    </> : m.example ? <>{m.extracted.map((f, i) => <span className="mist-sub" key={i}>{maskMailText(f.field)} · {maskMailText(f.value)}</span>)}<span className="mist-note">{uiText('示例整理结果')}</span></> : <span className="mist-sub">{uiText('尚未整理此邮件')}</span>}
    {can && <div className="mist-row" style={{ flexWrap: 'wrap' }}>
      {session.hasPermission('ai:chat') && <Button variant="ai" icon={Sparkles} disabled={disabled} data-ai-guide="emails.ai-analyze" data-ai-guide-label={uiText(analysis ? '重新整理' : 'AI 整理')} title={disabledReason ? uiText(disabledReason) : undefined} onClick={() => setConsent(true)}>{uiText(busy ? '正在整理…' : analysis ? '重新整理' : 'AI 整理')}</Button>}
      {analyzing && <Button onClick={cancelAnalyze}>{uiText('取消')}</Button>}
      {analysis && <Button disabled={disabled || maskedReadOnly} data-ai-guide="emails.ai-review" data-ai-guide-label={uiText(reviewed ? '修改复核' : '复核资料')} title={maskedReadOnly ? uiText('当前为脱敏只读预览，需完整成本、采购价及往来方权限后才可保存复核') : disabledReason ? uiText(disabledReason) : undefined} onClick={openReview}>{uiText(reviewed ? '修改复核' : '复核资料')}</Button>}
      {analysis && <XiaozhuLink question={ui`帮我处理邮件「${shortSubject}」的下一步。`} />}
      {m.attachments.length > 0 && m.folder !== 'trash' && session.hasPermission('ai:chat') && <Button size="sm" variant="quiet" icon={Sparkles} onClick={askXiaozhuAttachments}>{uiText('交给小竹核对附件')}</Button>}
    </div>}
    {showSubmitPicker && <div className="mist-row mist-mail-picker">
      <Select aria-label={uiText('提交到业务对象')} disabled={disabled} value={target} onChange={e => { const next = e.target.value; setTarget(next); setSubmitFailure(''); submitRevisionRef.current = next ? liveRevision() : undefined; }} placeholder={uiText(options.length ? '选择已关联对象' : m.links.length ? '已全部提交' : '请先关联业务对象')} options={options.map(l => ({ value: keyOf(l), label: `${uiText(EMAIL_LINK_LABEL[l.kind])} · ${maskMailText(emailLinkTarget(state, l, linkVisibility)!.label)}`, preserveLabel: true }))} />
      <Button disabled={disabled || !target} title={submitReason ? uiText(submitReason) : undefined} onClick={() => void submit()}>{uiText('提交到业务对象')}</Button>
    </div>}
    {showSubmitPicker && submitFailure && <Banner tone="bad" title={uiText('操作未完成')}>{uiText(submitFailure)}</Banner>}
    {m.submissions.map(s => { const business = emailLinkTarget(state, s.link, linkVisibility), canOpenBiz = business ? (!canOpenLinkTarget || canOpenLinkTarget(s.link.kind, business.view)) : false, task = state.tasks.find(t => t.id === s.taskId), mine = task?.assigneeIds.includes(String(session.user?.id)); return <div className="mist-col" key={s.taskId}>
      <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={s.resolution ? 'ok' : 'warn'}>{uiText(s.resolution ? s.resolution.outcome === 'handled' ? '已处理' : '不适用' : '待处理')}</Pill>{business && (canOpenBiz ? <TextLink onClick={() => onOpen(business.view, business.id)}><span>{maskMailText(business.label)}</span></TextLink> : <span>{maskMailText(business.label)}</span>)}</div>
      <span className="mist-note">{s.actor} · {shortWhen(s.at)}</span>{s.review?.fields.map(f => <span key={f.id} className="mist-sub">{maskMailText(f.field)} · {maskMailText(f.value)}</span>)}{s.review?.note && <span className="mist-sub">{maskMailText(s.review.note)}</span>}
      {s.resolution ? <span className="mist-sub">{maskMailText(s.resolution.note)} · {s.resolution.actor}</span> : mine && can && <Button disabled={disabled} title={disabledReason ? uiText(disabledReason) : undefined} onClick={() => { handlingRevisionRef.current = liveRevision(); setHandlingFailure(''); setHandling(s.taskId); setOutcome('handled'); setHandlingNote(''); }}>{uiText('记录处理结果')}</Button>}
    </div>; })}
    <Dialog open={consent} title={uiText('使用平台 AI 整理？')} onClose={() => setConsent(false)} footer={<><Button onClick={() => setConsent(false)}>{uiText('取消')}</Button><Button variant="ai" disabled={disabled || !canAiChat} title={disabledReason ? uiText(disabledReason) : undefined} data-ai-sensitive="true" onClick={() => void analyze()}>{uiText('开始整理')}</Button></>}>
      <p className="mist-sub">{uiText('将此邮件的主题和正文交给平台配置的模型。附件不参与；结果须复核后才能提交业务。')}</p>
    </Dialog>
    <Drawer open={editing} title={uiText('复核邮件资料')} onClose={closeReviewDrawer} footer={<><Button disabled={busy} onClick={closeReviewDrawer}>{uiText('取消')}</Button><Button variant="primary" disabled={disabled || maskedReadOnly || picked.some(id => !values[id]?.trim())} title={saveReviewReason ? uiText(saveReviewReason) : undefined} onClick={() => void save()}>{uiText('保存复核')}</Button></>}>
      {reviewFailure && <Banner tone="bad" title={uiText('操作未完成')}>{uiText(reviewFailure)}</Banner>}
      <fieldset className="mist-form-lock" disabled={disabled || maskedReadOnly}>
        <FormGrid><Field label={uiText('分类')} full><Select aria-label={uiText('分类')} disabled={disabled || maskedReadOnly} value={category} onChange={e => setCategory(e.target.value)} options={EMAIL_CATEGORIES.map(c => ({ value: c, label: uiText(c) }))} /></Field></FormGrid>
        {editingAnalysis?.fields.map(f => <div className="mist-col" key={f.id}>
          <Checkbox label={maskMailText(f.field)} preserveLabel disabled={disabled || maskedReadOnly} checked={picked.includes(f.id)} onChange={checked => setPicked(ids => checked ? [...ids, f.id] : ids.filter(id => id !== f.id))} />
          <TextInput aria-label={maskMailText(f.field)} value={values[f.id] || ''} disabled={disabled || maskedReadOnly || !picked.includes(f.id)} onChange={e => setValues(v => ({ ...v, [f.id]: e.target.value }))} />
          <span className="mist-sub">{uiText('原文依据')} · {maskMailText(f.quote)}</span>
        </div>)}
        <Field label={uiText('复核备注')}><TextArea aria-label={uiText('复核备注')} disabled={disabled || maskedReadOnly} value={note} onChange={e => setNote(e.target.value)} maxLength={1000} /></Field>
      </fieldset>
    </Drawer>
    <Dialog open={!!handling} title={uiText('记录处理结果')} onClose={closeHandlingDialog} footer={<><Button disabled={busy} onClick={closeHandlingDialog}>{uiText('取消')}</Button><Button disabled={disabled || !handlingNote.trim()} title={resolveReason ? uiText(resolveReason) : undefined} data-ai-sensitive="true" onClick={() => void resolve()}>{uiText('保存结果')}</Button></>}>
      {handlingFailure && <Banner tone="bad" title={uiText('操作未完成')}>{uiText(handlingFailure)}</Banner>}
      <fieldset className="mist-form-lock" disabled={disabled}><FormGrid><Field label={uiText('处理结果')} full><Select aria-label={uiText('处理结果')} disabled={disabled} value={outcome} onChange={e => setOutcome(e.target.value as typeof outcome)} options={[{ value: 'handled', label: uiText('已处理') }, { value: 'not_applicable', label: uiText('不适用') }]} /></Field><Field label={uiText('处理说明')} required full><TextArea aria-label={uiText('处理说明')} disabled={disabled} value={handlingNote} onChange={e => setHandlingNote(e.target.value)} maxLength={1000} /></Field></FormGrid></fieldset>
    </Dialog>
    {unsaved.dialog}
    {handlingUnsaved.dialog}
  </DetailBlock>;
}
