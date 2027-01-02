import { ui, uiText } from '../../../../../services/interfaceLanguage';
import { assertSafeRasterBlob } from '../../../../../services/safeImageBlob';
/** 公司管理 · 印章：管理员登记电子印章并指定用印人；所有成员可查看印章与用印记录，印章图片只给管理员和该章用印人。
 *  用印本身在签发单据时发生（单据中心「签发」），这里只登记、停用和查记录。 */
import React from 'react';
import { Ban, Plus, Stamp } from 'lucide-react';
import type { MistFile, MistState } from '../../../../../server/src/shared/mistWorkspace';
import { SEAL_IMAGE_MAX_BYTES } from '../../../../../server/src/shared/mistSeals';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { Banner, Button, Checkbox, DataTable, Dialog, EmptyState, Field, FormGrid, FormSection, Mono, Pill, Select, TextArea, TextInput, UploadZone, useToast, type Column } from '../../../../../components/mist';
import { useMistWorkspace } from '../../runtime/workspace';
import { useOptionalMistSession } from '../../runtime/auth';
import { workspaceMembers } from '../../runtime/members';
import { FileName } from '../../runtime/files';
import { businessWhen } from './pageKit';
import { useUnsavedGuard } from './useUnsavedGuard';
import { isRevisionConflictError } from './useRevisionLock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';

export type SealKind = 'company' | 'contract' | 'finance' | 'customs' | 'other';
/** fileId 只下发给公司管理员和该章用印人；其他成员看到的行没有 fileId。 */
export type MistSealView = { id: string; name: string; kind: SealKind; fileId?: string; userIds: string[]; status: 'active' | 'disabled'; createdAt: string; createdBy: string; updatedAt: string; disabledAt?: string; disabledBy?: string; disabledReason?: string };
export type MistSealUseView = { id: string; sealId: string; sealName: string; documentKind: string; documentId: string; documentNumber: string; fileId?: string; actorId: string; actor: string; at: string; reason: string };
type SealState = MistState & { seals?: MistSealView[]; sealUses?: MistSealUseView[] };
export const SEAL_KIND_LABEL: Record<SealKind, string> = { company: '公章', contract: '合同专用章', finance: '财务专用章', customs: '报关专用章', other: '其他印章' };
export const sealsOf = (state: MistState | null | undefined) => ((state as SealState | null | undefined)?.seals ?? []);
export const sealUsesOf = (state: MistState | null | undefined) => ((state as SealState | null | undefined)?.sealUses ?? []);
/** 当前账号可用于签发的印章：启用中且本人在用印人名单内。 */
export const usableSeals = (state: MistState | null | undefined, userId: string | undefined) => sealsOf(state).filter(seal => seal.status === 'active' && !!userId && seal.userIds.includes(userId));

// 只收 PNG：SVG 可携带脚本，印章会进入对外 PDF。
const ACCEPT = 'image/png';
type Draft = { id?: string; name: string; kind: SealKind; fileId: string; userIds: string[] };
const sealDraftSnapshot = (d: Draft) => stableJson({ id: d.id ?? '', name: d.name, kind: d.kind, fileId: d.fileId, userIds: d.userIds });
type RevisionToken = { scope: string; epoch: number; expectedRevision: number | undefined };
const validRevision = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

function SealImage({ fileId, state }: { fileId?: string; state: MistState }) {
  const { readFile, loading } = useMistWorkspace(), file = fileId ? state.files.find(f => f.id === fileId) : undefined;
  const [preview, setPreview] = React.useState<{ fileId: string; reader: typeof readFile; url: string } | null>(null);
  const url = !loading && file && preview?.fileId === file.id && preview.reader === readFile ? preview.url : '';
  React.useEffect(() => {
    // Reader identity follows the company/user binding: retry when ready and never display a blob from the previous scope.
    setPreview(null);
    if (!file || loading) return; let live = true, made = '';
    const controller = new AbortController();
    void readFile(file as MistFile, { signal: controller.signal }).then(blob => assertSafeRasterBlob(blob, { pngOnly: true })).then(blob => { if (!live) return; made = URL.createObjectURL(blob); setPreview({ fileId: file.id, reader: readFile, url: made }); }).catch(() => undefined);
    return () => { live = false; controller.abort(); if (made) URL.revokeObjectURL(made); };
  }, [file?.id, readFile, loading]);
  return <span className="mist-seal-image" data-empty={!url || undefined}>{url ? <img src={url} alt={uiText('印章图片')} /> : <Stamp size={22} aria-hidden="true" />}</span>;
}

export function CompanySealsSection({ canManage }: { canManage: boolean }) {
  const workspace = useMistWorkspace(), { state, run, uploadFile, saving, pending, pendingCreate } = workspace, toast = useToast(), session = useOptionalMistSession();
  const hasPending = Boolean(pending || pendingCreate);
  const [draft, setDraft] = React.useState<Draft | null>(null), [disable, setDisable] = React.useState<MistSealView | null>(null), [reason, setReason] = React.useState('');
  const [initialDraftSnapshot, setInitialDraftSnapshot] = React.useState<string | null>(null);
  const [initialDisableSnapshot, setInitialDisableSnapshot] = React.useState<string | null>(null);
  const [failure, setFailure] = React.useState(''), [uploading, setUploading] = React.useState(false);
  const draftDirty = Boolean(state) && !hasPending && !!draft && (uploading || (initialDraftSnapshot !== null && sealDraftSnapshot(draft) !== initialDraftSnapshot));
  const disableDirty = Boolean(state) && !hasPending && !!disable && initialDisableSnapshot !== null && reason !== initialDisableSnapshot;
  const dirty = draftDirty || disableDirty;
  const unsaved = useUnsavedGuard({ dirty });
  const dirtyRef = React.useRef(dirty);
  const unsavedReleaseRef = React.useRef(unsaved.release);
  const unsavedRestoreRef = React.useRef(unsaved.restore);
  const scopeKey = `${session?.sessionKey || session?.user?.id || ''}\0${workspace.workspace?.id ?? ''}`;
  const renderedRevision = validRevision(workspace.workspace?.revision);
  const scopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const draftRevisionRef = React.useRef<RevisionToken | null>(null);
  const selfUploadStepsRef = React.useRef(0);
  const disableRevisionRef = React.useRef<RevisionToken | null>(null);
  const busyRef = React.useRef(false);
  const opEpochRef = React.useRef(0);
  React.useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      opEpochRef.current += 1;
      busyRef.current = false;
    };
  }, []);
  React.useLayoutEffect(() => {
    unsavedReleaseRef.current = unsaved.release;
    unsavedRestoreRef.current = unsaved.restore;
    if (scopeRef.current !== scopeKey) {
      if (draftDirty || disableDirty) unsavedReleaseRef.current();
      dirtyRef.current = false;
      scopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      opEpochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      draftRevisionRef.current = null;
      selfUploadStepsRef.current = 0;
      disableRevisionRef.current = null;
      renderedRevisionRef.current = renderedRevision;
      busyRef.current = false;
      setInitialDraftSnapshot(null);
      setInitialDisableSnapshot(null);
      setDraft(null);
      setDisable(null);
      setReason('');
      setFailure('');
      setUploading(false);
      return;
    }
    dirtyRef.current = dirty;
    renderedRevisionRef.current = renderedRevision;
    if (ackRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision >= ackRevisionRef.current) {
      ackRevisionRef.current = undefined;
    }
    if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
  }, [scopeKey, renderedRevision, dirty, unsaved.release, unsaved.restore]);
  const captureRevision = (): RevisionToken => {
    const liveGetter = validRevision(workspace.getLiveRevision?.());
    const live = renderedRevisionRef.current !== undefined && liveGetter !== undefined
      ? Math.max(renderedRevisionRef.current, liveGetter)
      : (liveGetter ?? renderedRevisionRef.current);
    const ack = ackRevisionRef.current;
    const consumed = consumedRevisionRef.current;
    let expectedRevision: number | undefined;
    if (ack !== undefined && (consumed === undefined || ack > consumed)) {
      expectedRevision = live !== undefined && live > ack ? live : ack;
    } else if (consumed !== undefined) {
      expectedRevision = live !== undefined && live > consumed ? live : undefined;
    } else {
      expectedRevision = live;
    }
    return { scope: scopeRef.current, epoch: scopeEpochRef.current, expectedRevision };
  };
  const isTokenCurrent = (token: RevisionToken) =>
    mountedRef.current && scopeRef.current === token.scope && scopeEpochRef.current === token.epoch;
  const runWithLock = async (command: Parameters<typeof run>[0], lockToken: RevisionToken) => {
    const consumed = consumedRevisionRef.current;
    const effectiveRevision =
      lockToken.expectedRevision !== undefined && (consumed === undefined || lockToken.expectedRevision > consumed)
        ? lockToken.expectedRevision
        : undefined;
    const receipt = effectiveRevision !== undefined
      ? await run(command, { expectedRevision: effectiveRevision })
      : await run(command);
    if (isTokenCurrent(lockToken)) {
      const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
      const currentConsumed = consumedRevisionRef.current;
      if (nextRev !== undefined) {
        if (currentConsumed === undefined || nextRev > currentConsumed) {
          if (currentConsumed !== undefined) consumedRevisionRef.current = undefined;
          const live = renderedRevisionRef.current;
          const effective = Math.max(nextRev, ackRevisionRef.current ?? 0, live ?? 0);
          ackRevisionRef.current = live === undefined || effective > live ? effective : undefined;
        }
      } else if (effectiveRevision !== undefined) {
        consumedRevisionRef.current = currentConsumed === undefined
          ? effectiveRevision
          : Math.max(currentConsumed, effectiveRevision);
        if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= consumedRevisionRef.current) {
          ackRevisionRef.current = undefined;
        }
      }
    }
    return receipt;
  };
  React.useEffect(() => {
    if ((!canManage || !state) && !busyRef.current && !saving && !uploading) {
      if (dirtyRef.current) { unsavedReleaseRef.current(); dirtyRef.current = false; }
      draftRevisionRef.current = null;
      selfUploadStepsRef.current = 0;
      disableRevisionRef.current = null;
      setInitialDraftSnapshot(null);
      setInitialDisableSnapshot(null);
      setDraft(null);
      setDisable(null);
      setReason('');
      setFailure('');
    }
  }, [canManage, state, saving, uploading]);
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const hiddenSealTokens = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskSealText = React.useCallback(
    (raw?: string | null) => (raw && hiddenSealTokens.length ? replaceHiddenCounterpartyNames(raw, hiddenSealTokens) : (raw || '')),
    [hiddenSealTokens],
  );
  if (!state) return null;
  // 与负责人选择同一份公司名册（含公司库创建人），只能从在册成员中指定用印人。
  const seals = sealsOf(state), uses = sealUsesOf(state), members = workspaceMembers(workspace.workspace, state, session?.user);
  const inFlight = saving || uploading;
  const busy = inFlight || hasPending;
  const nameOf = (id: string) => {
    const active = members.find(m => m.id === id);
    if (active) return active.name;
    const knownName = state.memberGroups?.find(g => g.userId === id)?.name || uses.find(u => u.actorId === id)?.actor;
    return knownName ? ui`${knownName}（已移除）` : uiText('已移除成员');
  };
  const openCreateDraft = () => {
    const next: Draft = { name: '', kind: 'company', fileId: '', userIds: [] };
    unsavedRestoreRef.current();
    draftRevisionRef.current = captureRevision();
    selfUploadStepsRef.current = 0;
    setInitialDraftSnapshot(sealDraftSnapshot(next));
    setFailure('');
    setDraft(next);
  };
  const openEditDraft = (s: MistSealView) => {
    const next: Draft = { id: s.id, name: s.name, kind: s.kind, fileId: s.fileId ?? '', userIds: [...s.userIds] };
    unsavedRestoreRef.current();
    draftRevisionRef.current = captureRevision();
    selfUploadStepsRef.current = 0;
    setInitialDraftSnapshot(sealDraftSnapshot(next));
    setFailure('');
    setDraft(next);
  };
  const closeDraftNow = () => {
    if (inFlight || busyRef.current) { unsavedRestoreRef.current(); return; }
    if (dirtyRef.current) { unsavedReleaseRef.current(); dirtyRef.current = false; }
    draftRevisionRef.current = null;
    selfUploadStepsRef.current = 0;
    setInitialDraftSnapshot(null);
    setDraft(null);
    setFailure('');
  };
  const closeDraft = () => {
    if (inFlight || busyRef.current) return;
    unsaved.guard(closeDraftNow);
  };
  const openDisableDialog = (s: MistSealView) => {
    unsavedRestoreRef.current();
    disableRevisionRef.current = captureRevision();
    setInitialDisableSnapshot('');
    setFailure('');
    setReason('');
    setDisable(s);
  };
  const closeDisableNow = () => {
    if (inFlight || busyRef.current) { unsavedRestoreRef.current(); return; }
    if (dirtyRef.current) { unsavedReleaseRef.current(); dirtyRef.current = false; }
    disableRevisionRef.current = null;
    setInitialDisableSnapshot(null);
    setDisable(null);
    setReason('');
    setFailure('');
  };
  const closeDisableDialog = () => {
    if (inFlight || busyRef.current) return;
    unsaved.guard(closeDisableNow);
  };
  const upload = async (files: File[]) => {
    const file = files[0]; if (!canManage || !file || !draft || busyRef.current || busy) return;
    if (draft.id) { setFailure('更换印章图片请停用原章后新建'); return; }
    if (file.type !== 'image/png') { setFailure('印章图片须为透明底 PNG'); return; }
    if (file.size > SEAL_IMAGE_MAX_BYTES) { setFailure('印章图片须为不超过 2 MB 的透明底 PNG'); return; }
    const boundScope = scopeRef.current, boundEpoch = scopeEpochRef.current;
    const token = ++opEpochRef.current;
    busyRef.current = true;
    setUploading(true); setFailure('');
    try { const stored = await uploadFile(file); if (mountedRef.current && scopeRef.current === boundScope && scopeEpochRef.current === boundEpoch && opEpochRef.current === token) { selfUploadStepsRef.current += 1; setDraft(d => d && { ...d, fileId: stored.id }); } }
    catch (e) { if (mountedRef.current && scopeRef.current === boundScope && scopeEpochRef.current === boundEpoch && opEpochRef.current === token) setFailure(e instanceof Error ? e.message : '印章图片上传失败'); }
    finally { if (mountedRef.current && scopeRef.current === boundScope && scopeEpochRef.current === boundEpoch && opEpochRef.current === token) { busyRef.current = false; setUploading(false); } }
  };
  const save = async () => {
    if (!canManage || !draft || busyRef.current || busy) return;
    if (!draft.name.trim()) return setFailure('请填写印章名称');
    if (!draft.fileId) return setFailure('请上传印章图片');
    if (!draft.userIds.length) return setFailure('请至少指定一名用印人');
    const baseToken = draftRevisionRef.current ?? captureRevision();
    const liveNow = captureRevision().expectedRevision;
    let lockToken: RevisionToken = baseToken;
    if (baseToken.expectedRevision !== undefined && selfUploadStepsRef.current > 0 && liveNow === baseToken.expectedRevision + selfUploadStepsRef.current) {
      lockToken = { ...baseToken, expectedRevision: liveNow };
      draftRevisionRef.current = lockToken;
      selfUploadStepsRef.current = 0;
    }
    const token = ++opEpochRef.current;
    busyRef.current = true;
    setFailure('');
    try {
      await runWithLock({ type: 'seal.save', payload: { ...(draft.id ? { id: draft.id } : {}), name: draft.name.trim(), kind: draft.kind, fileId: draft.fileId, userIds: draft.userIds } } as never, lockToken);
      if (isTokenCurrent(lockToken) && opEpochRef.current === token) { if (dirtyRef.current) { unsavedReleaseRef.current(); dirtyRef.current = false; } draftRevisionRef.current = null; selfUploadStepsRef.current = 0; setInitialDraftSnapshot(null); setDraft(null); toast('印章已保存'); }
    }
    catch (e) {
      if (isTokenCurrent(lockToken) && opEpochRef.current === token) {
        if (isRevisionConflictError(e)) {
          selfUploadStepsRef.current = 0;
          consumedRevisionRef.current = undefined;
          const liveRev = validRevision(workspace.getLiveRevision?.());
          if (liveRev !== undefined) renderedRevisionRef.current = liveRev;
          draftRevisionRef.current = captureRevision();
        }
        unsavedRestoreRef.current();
        setFailure(e instanceof Error ? e.message : '印章保存失败');
      }
    }
    finally { if (isTokenCurrent(lockToken) && opEpochRef.current === token) busyRef.current = false; }
  };
  const confirmDisable = async () => {
    if (!canManage || !disable || busyRef.current || busy) return;
    if (!reason.trim()) return setFailure('请填写停用原因');
    const lockToken = disableRevisionRef.current ?? captureRevision();
    const token = ++opEpochRef.current;
    busyRef.current = true;
    setFailure('');
    try {
      await runWithLock({ type: 'seal.disable', payload: { id: disable.id, reason: reason.trim() } } as never, lockToken);
      if (isTokenCurrent(lockToken) && opEpochRef.current === token) { if (dirtyRef.current) { unsavedReleaseRef.current(); dirtyRef.current = false; } disableRevisionRef.current = null; setInitialDisableSnapshot(null); setDisable(null); setReason(''); toast('印章已停用'); }
    }
    catch (e) {
      if (isTokenCurrent(lockToken) && opEpochRef.current === token) {
        if (isRevisionConflictError(e)) {
          consumedRevisionRef.current = undefined;
          const liveRev = validRevision(workspace.getLiveRevision?.());
          if (liveRev !== undefined) renderedRevisionRef.current = liveRev;
          disableRevisionRef.current = captureRevision();
        }
        unsavedRestoreRef.current();
        setFailure(e instanceof Error ? e.message : '印章停用失败');
      }
    }
    finally { if (isTokenCurrent(lockToken) && opEpochRef.current === token) busyRef.current = false; }
  };
  const columns: Column<MistSealView>[] = [
    { key: 'seal', header: '印章', width: 'minmax(220px,2fr)', render: s => <span className="mist-row" style={{ gap: 12 }}><SealImage fileId={s.fileId} state={state} /><span className="mist-col" style={{ gap: 2 }}><span>{s.name}</span><span className="mist-note">{uiText(SEAL_KIND_LABEL[s.kind])}</span></span></span> },
    { key: 'users', header: '用印人', width: 'minmax(160px,1.4fr)', render: s => <span>{s.userIds.map(nameOf).join('、')}</span> },
    { key: 'status', header: '状态', width: '96px', render: s => <Pill tone={s.status === 'active' ? 'ok' : 'neutral'}>{uiText(s.status === 'active' ? '已启用' : '已停用')}</Pill> },
    ...(canManage ? [{ key: 'act', header: '', width: '150px', render: (s: MistSealView) => s.status === 'active' ? <span className="mist-row" style={{ gap: 4, justifyContent: 'flex-end' }}>
      <Button size="sm" variant="quiet" disabled={busy} data-ai-sensitive="false" onClick={() => openEditDraft(s)}>{uiText('编辑')}</Button>
      <Button size="sm" variant="quiet" icon={Ban} disabled={busy} data-ai-sensitive="false" onClick={() => openDisableDialog(s)}>{uiText('停用')}</Button></span> : null }] : []),
  ];
  const useColumns: Column<MistSealUseView>[] = [
    { key: 'at', header: '时间', width: '150px', render: u => <span className="mist-num">{businessWhen(u.at)}</span> },
    { key: 'seal', header: '印章', width: 'minmax(120px,1fr)', render: u => <span>{u.sealName}</span> },
    { key: 'doc', header: '单据', width: 'minmax(140px,1.2fr)', render: u => {
      // Review only the explicitly projected stamped PDF, never infer a newer file.
      const file=!workspace.loading&&u.fileId?state.files.find(file=>file.id===u.fileId&&file.mimeType==='application/pdf'):undefined;
      return file?<FileName file={file} formatName={maskSealText} label={<Mono preserve>{u.documentNumber}</Mono>} />:<Mono preserve>{u.documentNumber}</Mono>;
    } },
    { key: 'actor', header: '用印人', width: '96px', render: u => <span>{u.actor}</span> },
    { key: 'reason', header: '事由', width: 'minmax(160px,2fr)', render: u => <span>{maskSealText(u.reason)}</span> },
  ];
  return <>
    <FormSection title={uiText('印章')}>
      {canManage && <div className="mist-row" style={{ justifyContent: 'flex-end' }}><Button icon={Plus} disabled={busy} data-ai-guide="admin.seals-register" data-ai-guide-label={uiText('登记印章')} data-ai-sensitive="false" onClick={openCreateDraft}>{uiText('登记印章')}</Button></div>}
      <DataTable ariaLabel={uiText('印章')} rows={[...seals].sort((a, b) => (a.status === b.status ? 0 : a.status === 'active' ? -1 : 1))} rowKey={s => s.id} columns={columns}
        empty={<EmptyState title={uiText(canManage ? '还没有登记印章' : '公司还没有登记印章')} />} />
    </FormSection>
    <FormSection title={uiText('用印记录')}>
      <DataTable ariaLabel={uiText('用印记录')} rows={[...uses].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 200)} rowKey={u => u.id} columns={useColumns} empty={<EmptyState compact title={uiText('暂无用印记录')} />} />
    </FormSection>
    <Dialog open={!!draft} onClose={closeDraft} title={uiText(draft?.id ? '编辑印章' : '登记印章')} icon={Stamp} width={620}
      footer={<><Button disabled={inFlight} onClick={closeDraft}>{uiText(hasPending ? '关闭' : '取消')}</Button><Button variant="primary" loading={saving} disabled={busy} onClick={() => void save()}>{uiText('保存')}</Button></>}>
      {draft && <div className="mist-col">
        {failure && <Banner tone="bad" title={uiText('未能保存')} preserveText>{uiText(failure)}</Banner>}
        <FormGrid>
          <Field label={uiText('印章名称')} required><TextInput aria-label={uiText('印章名称')} value={draft.name} maxLength={60} disabled={busy} onChange={e => setDraft({ ...draft, name: e.target.value })} /></Field>
          <Field label={uiText('类型')} required><Select aria-label={uiText('印章类型')} value={draft.kind} disabled={busy} options={(Object.keys(SEAL_KIND_LABEL) as SealKind[]).map(k => ({ value: k, label: uiText(SEAL_KIND_LABEL[k]) }))} onChange={e => setDraft({ ...draft, kind: e.target.value as SealKind })} /></Field>
          <Field group label={uiText('印章图片')} required full hint={draft.id ? undefined : uiText('透明底 PNG')}>{draft.fileId
            ? <div className="mist-row" style={{ gap: 12 }}><SealImage fileId={draft.fileId} state={state} />{!draft.id ? <Button size="sm" variant="quiet" disabled={busy} onClick={() => setDraft({ ...draft, fileId: '' })}>{uiText('更换')}</Button> : <span className="mist-note">{uiText('更换印章图片请停用原章后新建')}</span>}</div>
            : draft.id
              ? <span className="mist-note">{uiText('更换印章图片请停用原章后新建')}</span>
              : <UploadZone title={uiText(uploading ? '上传中…' : '上传印章图片')} accept={ACCEPT} multiple={false} disabled={busy} onFiles={files => void upload(files)} />}</Field>
          <Field group label={uiText('用印人')} required full>
            <div className="mist-col" style={{ gap: 6 }}>
              {members.map(m => <Checkbox key={m.id} label={m.name} preserveLabel checked={draft.userIds.includes(m.id)} disabled={busy}
                onChange={on => setDraft({ ...draft, userIds: on ? [...draft.userIds, m.id] : draft.userIds.filter(id => id !== m.id) })} />)}
              {draft.userIds.filter(id => !members.some(m => m.id === id)).map(id => <Checkbox key={id} label={nameOf(id)} preserveLabel checked disabled={busy}
                onChange={on => setDraft({ ...draft, userIds: on ? [...draft.userIds, id] : draft.userIds.filter(x => x !== id) })} />)}
            </div>
          </Field>
        </FormGrid>
      </div>}
    </Dialog>
    <Dialog open={!!disable} onClose={closeDisableDialog} title={uiText('停用印章')} tone="bad" width={520}
      footer={<><Button disabled={inFlight} onClick={closeDisableDialog}>{uiText(hasPending ? '关闭' : '取消')}</Button><Button variant="danger" loading={saving} disabled={busy} onClick={() => void confirmDisable()}>{uiText('停用')}</Button></>}>
      {disable && <div className="mist-col">
        {failure && <Banner tone="bad" title={uiText('未能停用')} preserveText>{uiText(failure)}</Banner>}
        <Field label={uiText('停用原因')} required><TextArea aria-label={uiText('停用原因')} rows={3} maxLength={200} value={reason} disabled={busy} onChange={e => setReason(e.target.value)} /></Field>
      </div>}
    </Dialog>
    {unsaved.dialog}
  </>;
}
