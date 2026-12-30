/**
 * 公司管理 · 小组范围（规格 §3.2，P5）。为人事小组设置协作范围：若干条条件（客户 × 业务线 × 季节 × 供应商/工厂）取并集，
 * 加手选业务与排除；编辑时即时预览匹配结果，保存写调整记录。小组本身（名称、成员）在人事中维护。
 */
import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Banner, Button, Field, FormGrid, FormSection, Pill, Select, SettingRow, Skeleton, TextInput } from '../../../../components/mist';
import { interfaceLocale, ui, uiText, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import type { MistTeamScope, TeamScopeNodeKind, TeamScopePreview, TeamScopeRef } from '../../../../server/src/shared/mistTeamScope';
import { stableJson } from '../../../../server/src/shared/stableJson';
import { useOptionalMistSession } from '../runtime/auth';
import { activeCustomers } from '../runtime/activeCustomers';
import { mistApiRequest, useMistWorkspace } from '../runtime/workspace';
import { businessWhen } from './modules/pageKit';
import { FailureNotice } from '../runtime/FailureNotice';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { useStableKeys } from './modules/useStableKeys';
import { isOrderWritableInScope } from './modules/PricingPage';
import { isQuotationWriteOutOfScope } from './modules/QuotationsPage';

type RevisionToken = { scope: string; epoch: number; expectedRevision: number | undefined };
const validRevision = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

type Row = { id: string; name: string; scope: MistTeamScope | null; counts: Record<TeamScopeNodeKind, number> | null };
type Condition = { customerId: string; line: string; season: string; supplierId: string };
const KIND_LABEL: Record<TeamScopeNodeKind, string> = { order: '订单', quotation: '报价', development: '开发', opportunity: '商机' };
const KINDS: TeamScopeNodeKind[] = ['order', 'quotation', 'development', 'opportunity'];
export const countText = (counts: Record<TeamScopeNodeKind, number> | null | undefined) => {
  if (!counts) return uiText('未设置范围');
  const order = counts.order ?? 0;
  const quotation = counts.quotation ?? 0;
  const development = counts.development ?? 0;
  const opportunity = counts.opportunity ?? 0;
  const formatted = ui`订单 ${order}、报价 ${quotation}、开发 ${development}、商机 ${opportunity}`;
  if (interfaceLocale() === 'en-US' && formatted.includes('、')) {
    return [
      `${uiText('订单')} ${order}`,
      `${uiText('报价')} ${quotation}`,
      `${uiText('开发')} ${development}`,
      `${uiText('商机')} ${opportunity}`,
    ].join(', ');
  }
  return formatted;
};
const blank = (): Condition => ({ customerId: '', line: '', season: '', supplierId: '' });
const compact = (c: Condition) => Object.fromEntries(Object.entries(c).filter(([, value]) => value.trim())) as Partial<Condition>;
const scopeFingerprint = (scope: MistTeamScope | null | undefined) => {
  if (!scope) return 'none';
  return JSON.stringify({
    updatedAt: scope.updatedAt ?? '',
    updatedById: scope.updatedById ?? '',
    conditions: (scope.conditions ?? []).map(c => ({
      customerId: c.customerId ?? '',
      line: c.line ?? '',
      season: c.season ?? '',
      supplierId: c.supplierId ?? '',
    })),
    picks: (scope.picks ?? []).map(r => `${r.kind}:${r.id}`),
    exclusions: (scope.exclusions ?? []).map(r => `${r.kind}:${r.id}`),
    historyLen: scope.history?.length ?? 0,
    lastHistoryAt: scope.history?.[0]?.at ?? '',
  });
};
const SCOPE_CONFLICT_MESSAGE = '规则已更新，请核对后重试';

export function TeamScopesSection({ canEdit, initialTeamId, onReturnToTeam }: { canEdit: boolean; initialTeamId?: string; onReturnToTeam?: (teamId: string) => void }) {
  useInterfaceLanguage();
  const session = useOptionalMistSession();
  const workspace = useMistWorkspace(), state = workspace.state, id = workspace.workspace?.id;
  const scopeKey = `${session?.sessionKey || session?.user?.id || ''}\0${id ?? ''}`;
  const renderedRevision = validRevision(workspace.workspace?.revision);
  const [rows, setRows] = React.useState<Row[] | null>(null), [error, setError] = React.useState(''), [teamId, setTeamId] = React.useState('');
  const [conditions, setConditions] = React.useState<Condition[]>([]), [picks, setPicks] = React.useState<TeamScopeRef[]>([]), [exclusions, setExclusions] = React.useState<TeamScopeRef[]>([]), [note, setNote] = React.useState('');
  const [initialSnapshot, setInitialSnapshot] = React.useState<{ teamId: string; snapshot: string } | null>(null);
  const [preview, setPreview] = React.useState<TeamScopePreview | null>(null), [previewError, setPreviewError] = React.useState(''), [saveError, setSaveError] = React.useState(''), [busy, setBusy] = React.useState(false);
  const [conflict, setConflict] = React.useState('');
  const draftSnapshot = React.useCallback(
    (nextConditions: Condition[], nextPicks: TeamScopeRef[], nextExclusions: TeamScopeRef[], nextNote: string) =>
      stableJson({
        conditions: nextConditions.map(c => ({
          customerId: c.customerId,
          line: c.line,
          season: c.season,
          supplierId: c.supplierId,
        })),
        picks: nextPicks.map(r => ({ kind: r.kind, id: r.id })).sort((a, b) => `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`)),
        exclusions: nextExclusions.map(r => ({ kind: r.kind, id: r.id })).sort((a, b) => `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`)),
        note: nextNote,
      }),
    [],
  );
  const conditionKeys = useStableKeys(conditions.length);
  const mountedRef = React.useRef(true);
  const loadSeqRef = React.useRef(0);
  const loadAbortRef = React.useRef<AbortController | null>(null);
  const saveCheckAbortRef = React.useRef<AbortController | null>(null);
  const scopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const workspaceIdRef = React.useRef(id);
  const teamIdRef = React.useRef(teamId);
  const editBaselineRef = React.useRef<{ teamId: string; fingerprint: string } | null>(null);
  const editRevisionRef = React.useRef<RevisionToken | null>(null);
  const syncBaselineTeamRef = React.useRef<string | null>(null);
  const savingRef = React.useRef(false);
  React.useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadSeqRef.current += 1;
      loadAbortRef.current?.abort();
      loadAbortRef.current = null;
      saveCheckAbortRef.current?.abort();
      saveCheckAbortRef.current = null;
      savingRef.current = false;
    };
  }, []);
  React.useLayoutEffect(() => {
    teamIdRef.current = teamId;
  }, [teamId]);
  React.useLayoutEffect(() => {
    if (scopeRef.current !== scopeKey) {
      scopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      loadSeqRef.current += 1;
      loadAbortRef.current?.abort();
      loadAbortRef.current = null;
      saveCheckAbortRef.current?.abort();
      saveCheckAbortRef.current = null;
      workspaceIdRef.current = id;
      teamIdRef.current = '';
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      editRevisionRef.current = null;
      renderedRevisionRef.current = renderedRevision;
      editBaselineRef.current = null;
      syncBaselineTeamRef.current = null;
      savingRef.current = false;
      setBusy(false);
      setTeamId('');
      conditionKeys.reset(0);
      setConditions([]);
      setPicks([]);
      setExclusions([]);
      setNote('');
      setInitialSnapshot(null);
      setConflict('');
      setSaveError('');
      return;
    }
    workspaceIdRef.current = id;
    renderedRevisionRef.current = renderedRevision;
    if (ackRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision >= ackRevisionRef.current) {
      ackRevisionRef.current = undefined;
    }
    if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
  }, [scopeKey, renderedRevision, id]);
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
  const runWithLock = async (command: Parameters<typeof workspace.run>[0], token: RevisionToken) => {
    const consumed = consumedRevisionRef.current;
    const effectiveRevision =
      token.expectedRevision !== undefined && (consumed === undefined || token.expectedRevision > consumed)
        ? token.expectedRevision
        : undefined;
    const receipt = effectiveRevision !== undefined
      ? await workspace.run(command, { expectedRevision: effectiveRevision })
      : await workspace.run(command);
    if (isTokenCurrent(token)) {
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
  const reconcileLoadedRows = React.useCallback((nextRows: Row[]) => {
    const activeTeamId = teamIdRef.current;
    if (!activeTeamId) return;
    const latestRow = nextRows.find(row => row.id === activeTeamId);
    if (syncBaselineTeamRef.current === activeTeamId) {
      syncBaselineTeamRef.current = null;
      if (latestRow) {
        editBaselineRef.current = { teamId: latestRow.id, fingerprint: scopeFingerprint(latestRow.scope) };
        setConflict('');
      }
      return;
    }
    if (savingRef.current) return;
    const baseline = editBaselineRef.current;
    if (baseline && baseline.teamId === activeTeamId && (!latestRow || scopeFingerprint(latestRow.scope) !== baseline.fingerprint)) {
      setConflict(SCOPE_CONFLICT_MESSAGE);
      setSaveError('');
    }
  }, []);
  const load = React.useCallback(async (): Promise<Row[] | null> => {
    loadAbortRef.current?.abort();
    const seq = ++loadSeqRef.current;
    if (!id) {
      loadAbortRef.current = null;
      return null;
    }
    const controller = new AbortController();
    loadAbortRef.current = controller;
    setError('');
    try {
      const data = await mistApiRequest(`/api/mist/workspaces/${encodeURIComponent(id)}/team-scopes`, { signal: controller.signal });
      if (!mountedRef.current || seq !== loadSeqRef.current || controller.signal.aborted) return null;
      const nextRows: Row[] = Array.isArray(data?.teams) ? data.teams : [];
      setRows(nextRows);
      reconcileLoadedRows(nextRows);
      return nextRows;
    } catch (failure) {
      if (!mountedRef.current || seq !== loadSeqRef.current || controller.signal.aborted) return null;
      // 保留本人已保存后的同步标记，避免紧随刷新瞬时断网恢复后误报他人修改冲突。
      setError(failure instanceof Error ? failure.message : '小组范围读取失败');
      setRows([]);
      return null;
    } finally {
      if (loadAbortRef.current === controller) loadAbortRef.current = null;
    }
  }, [id, reconcileLoadedRows]);
  React.useEffect(() => {
    void load();
    return () => {
      loadAbortRef.current?.abort();
      loadAbortRef.current = null;
    };
  }, [load, workspace.workspace?.revision]);
  const team = rows?.find(row => row.id === teamId);
  const access = workspace.workspace?.access;
  const manageableCustomers = access?.manageableCustomerIds;
  const isRestrictedScope = Array.isArray(manageableCustomers);
  const meId = session?.user?.id || '';
  const canReadSuppliers = session ? session.hasPermission('suppliers:read') : true;
  const canReadCustomers = session ? session.hasPermission('relations:read') : true;
  const inTeamViews = (kind: string, recId?: string) =>
    Boolean(recId && Object.values(access?.teamViews ?? {}).some(refs => refs?.some(r => r.kind === kind && r.id === recId)));
  const collabOpps = state ? (state.crm?.opportunities ?? []).filter(o => (Boolean(meId) && o.ownerId === meId) || inTeamViews('opportunity', o.id)) : [];
  const isOpportunityWritable = (o: NonNullable<NonNullable<typeof state>['crm']>['opportunities'][number]) =>
    !isRestrictedScope || Boolean((o.customerId && manageableCustomers.includes(o.customerId)) || (meId && o.ownerId === meId) || inTeamViews('opportunity', o.id));
  const isDevWritable = (d: NonNullable<typeof state>['devs'][number]) =>
    !isRestrictedScope || Boolean((d.customerId && manageableCustomers.includes(d.customerId)) || (meId && d.ownerId === meId) || inTeamViews('development', d.id) || collabOpps.some(o => o.devIds?.includes(d.id)));
  const allScopeCustomerIds = isRestrictedScope && state
    ? (() => {
        const ids = new Set(manageableCustomers);
        for (const o of state.crm?.opportunities ?? []) if (o.customerId && isOpportunityWritable(o)) ids.add(o.customerId);
        for (const o of state.orders ?? []) if ((!o.governance || o.governance.status === 'approved') && o.customerId && isOrderWritableInScope(o, state, access, meId)) ids.add(o.customerId);
        for (const q of state.market?.quotations ?? []) if (q.approval?.status === 'approved' && q.customerId && !isQuotationWriteOutOfScope(q, state, access, meId)) ids.add(q.customerId);
        return ids;
      })()
    : null;
  const allRecords: Array<TeamScopeRef & { label: string; writable: boolean }> = state
    ? [
        ...state.orders.map(o => ({ kind: 'order' as const, id: o.id, label: `${ui`订单 ${o.code}`} · ${canReadCustomers ? o.customer : uiText('指定客户')}`, writable: isOrderWritableInScope(o, state, access, meId) })),
        ...(state.market?.quotations ?? []).map(q => ({ kind: 'quotation' as const, id: q.id, label: ui`报价 ${q.code || q.id}`, writable: !isQuotationWriteOutOfScope(q, state, access, meId) })),
        ...(state.devs ?? []).map(d => ({ kind: 'development' as const, id: d.id, label: `${ui`开发 ${d.code}`} · ${d.name}`, writable: isDevWritable(d) })),
        ...(state.crm?.opportunities ?? []).map(o => ({ kind: 'opportunity' as const, id: o.id, label: `${uiText('商机')} ${o.title}`, writable: isOpportunityWritable(o) })),
      ]
    : [];
  const writableRecordKeys = new Set(allRecords.filter(r => r.writable).map(r => `${r.kind}:${r.id}`));
  const hasOutOfScopeExistingScope = (row?: Row): boolean => {
    if (!isRestrictedScope || !state || !row?.scope) return false;
    if ((row.scope.conditions ?? []).some(c => !c.customerId || !allScopeCustomerIds?.has(c.customerId))) return true;
    if ((row.scope.picks ?? []).some(r => !writableRecordKeys.has(`${r.kind}:${r.id}`))) return true;
    if ((row.scope.exclusions ?? []).some(r => !writableRecordKeys.has(`${r.kind}:${r.id}`))) return true;
    return false;
  };
  const isOwnRestrictedTeam = Boolean(
    isRestrictedScope && team && Object.prototype.hasOwnProperty.call(access?.teamViews ?? {}, team.id),
  );
  const effectiveCanEdit = canEdit && !isOwnRestrictedTeam && !hasOutOfScopeExistingScope(team);
  const currentSnapshot = React.useMemo(
    () => (teamId ? draftSnapshot(conditions, picks, exclusions, note) : null),
    [teamId, conditions, picks, exclusions, note, draftSnapshot],
  );
  const dirty = Boolean(
    state &&
    effectiveCanEdit &&
    !workspace.pending &&
    !workspace.pendingCreate &&
    team &&
    initialSnapshot &&
    initialSnapshot.teamId === team.id &&
    currentSnapshot !== null &&
    currentSnapshot !== initialSnapshot.snapshot,
  );
  const unsaved = useUnsavedGuard({ dirty });
  const ensureEditRevision = () => {
    if (editRevisionRef.current === null) editRevisionRef.current = captureRevision();
  };
  const edit = (row: Row) => {
    const nextConditions = (row.scope?.conditions ?? []).map(c => ({ customerId: c.customerId ?? '', line: c.line ?? '', season: c.season ?? '', supplierId: c.supplierId ?? '' }));
    const nextPicks = (row.scope?.picks ?? []).map(r => ({ kind: r.kind, id: r.id }));
    const nextExclusions = (row.scope?.exclusions ?? []).map(r => ({ kind: r.kind, id: r.id }));
    editBaselineRef.current = { teamId: row.id, fingerprint: scopeFingerprint(row.scope) };
    editRevisionRef.current = captureRevision();
    syncBaselineTeamRef.current = null;
    setConflict('');
    setSaveError('');
    setTeamId(row.id); setNote(''); setPreview(null); setPreviewError('');
    conditionKeys.reset(nextConditions.length);
    setConditions(nextConditions);
    setPicks(nextPicks); setExclusions(nextExclusions);
    setInitialSnapshot({ teamId: row.id, snapshot: draftSnapshot(nextConditions, nextPicks, nextExclusions, '') });
    unsaved.restore();
  };
  const selectTeam = (row: Row) => {
    if (busy || savingRef.current) return;
    unsaved.guard(() => edit(row));
  };
  const linkedTeam = React.useRef('');
  React.useEffect(() => {
    const key = initialTeamId && id ? `${id}:${initialTeamId}` : '';
    if (!key) { linkedTeam.current = ''; return; }
    if (linkedTeam.current === key || !rows) return;
    const row = rows.find(item => item.id === initialTeamId);
    if (row) { linkedTeam.current = key; edit(row); }
  }, [initialTeamId, id, rows]);
  const input = React.useMemo(() => ({ teamId, conditions: conditions.map(compact), picks, exclusions }), [teamId, conditions, picks, exclusions]);
  // 即时预览：停顿 300ms 后在服务端最新完整数据上匹配（不写库）。
  React.useEffect(() => {
    if (!id || !teamId) return;
    let live = true;
    const controller = new AbortController();
    setPreview(null); setPreviewError('');
    const timer = setTimeout(() => {
      void mistApiRequest(`/api/mist/workspaces/${encodeURIComponent(id)}/team-scopes/preview`, {
        method: 'POST',
        body: JSON.stringify(input),
        signal: controller.signal,
      })
        .then(data => { if (live && !controller.signal.aborted) { setPreview(data.preview); setPreviewError(''); } })
        .catch(failure => {
          if (live && !controller.signal.aborted && (failure as { name?: string })?.name !== 'AbortError') {
            setPreview(null);
            setPreviewError(failure instanceof Error ? failure.message : '预览失败');
          }
        });
    }, 300);
    return () => { live = false; clearTimeout(timer); controller.abort(); };
  }, [id, input, workspace.workspace?.revision]);
  const canEditRef = React.useRef(effectiveCanEdit);
  canEditRef.current = effectiveCanEdit;
  if (!state) return null;
  const writableScopeCustomerIds = new Set(
    activeCustomers(state)
      .filter(c => !allScopeCustomerIds || allScopeCustomerIds.has(c.id))
      .map(c => c.id),
  );
  const baseCustomers = activeCustomers(state)
    .filter(c => writableScopeCustomerIds.has(c.id))
    .map(c => ({ value: c.id, label: canReadCustomers ? `${c.code ? c.code + ' · ' : ''}${c.name}` : uiText('指定客户'), preserveLabel: canReadCustomers }));
  const emptyCustomerOption = isRestrictedScope ? { value: '', label: '请选择客户' } : { value: '', label: '不限客户' };
  const customerOptionsFor = (selectedId: string) => {
    if (!selectedId || baseCustomers.some(opt => opt.value === selectedId)) {
      return [emptyCustomerOption, ...baseCustomers];
    }
    const existing = state.customers.find(c => c.id === selectedId);
    const preservedLabel = canReadCustomers && existing ? `${existing.code ? existing.code + ' · ' : ''}${existing.name}` : uiText('指定客户');
    return [emptyCustomerOption, { value: selectedId, label: preservedLabel, preserveLabel: canReadCustomers && !!existing }, ...baseCustomers];
  };
  const isOutOfScopeCustomer = (selectedId: string) =>
    Boolean(allScopeCustomerIds && selectedId && !allScopeCustomerIds.has(selectedId));
  const baseSuppliers = canReadSuppliers
    ? (state.market?.suppliers ?? []).map(s => ({ value: s.id, label: `${s.code} · ${s.name}`, preserveLabel: true }))
    : [];
  const supplierOptionsFor = (selectedId: string) => {
    if (!selectedId || baseSuppliers.some(opt => opt.value === selectedId)) {
      return [{ value: '', label: '不限供应商/工厂' }, ...baseSuppliers];
    }
    return [{ value: '', label: '不限供应商/工厂' }, { value: selectedId, label: canReadSuppliers ? selectedId : uiText('指定供应商/工厂'), preserveLabel: canReadSuppliers }, ...baseSuppliers];
  };
  const records = allRecords.filter(r => r.writable);
  const wsLocked = Boolean(workspace.saving || workspace.pending || workspace.pendingCreate);
  const formLocked = !effectiveCanEdit || busy || wsLocked || !!conflict;
  const refKey = (r: TeamScopeRef) => `${r.kind}:${r.id}`, labelOf = (r: TeamScopeRef) => allRecords.find(x => refKey(x) === refKey(r))?.label ?? `${uiText(KIND_LABEL[r.kind])} ${r.id}`;
  const refPicker = (label: string, list: TeamScopeRef[], set: (next: TeamScopeRef[]) => void) => <Field label={uiText(label)}>
    <div className="mist-col" style={{ gap: 6 }}>
      {list.map(r => {
        const entry = allRecords.find(x => refKey(x) === refKey(r));
        const itemReadOnly = isRestrictedScope && (!entry || !entry.writable);
        return <span key={refKey(r)} className="mist-row"><span>{labelOf(r)}</span>{effectiveCanEdit && <Button size="sm" variant="quiet" icon={Trash2} disabled={formLocked || itemReadOnly} aria-label={ui`移出 ${labelOf(r)}`} onClick={() => { ensureEditRevision(); set(list.filter(x => refKey(x) !== refKey(r))); }} />}</span>;
      })}
      {effectiveCanEdit && <Select aria-label={ui`添加${uiText(label)}`} value="" disabled={formLocked} placeholder={ui`添加${uiText(label)}`} options={records.filter(r => !list.some(x => refKey(x) === refKey(r))).map(r => ({ value: refKey(r), label: r.label, preserveLabel: true }))}
        onChange={event => { const r = records.find(x => refKey(x) === event.target.value); if (r) { ensureEditRevision(); set([...list, { kind: r.kind, id: r.id }]); } }} />}
    </div>
  </Field>;
  const save = async () => {
    if (!canEditRef.current || busy || savingRef.current || wsLocked || !id || !teamId) return;
    if (conflict) {
      setSaveError('');
      return;
    }
    if (isRestrictedScope && conditions.some(c => !c.customerId.trim())) {
      setSaveError('受限管辖账号设置小组范围条件时必须指定客户');
      return;
    }
    const token = editRevisionRef.current ?? captureRevision();
    const targetWorkspaceId = id;
    const targetTeamId = teamId;
    const baseline = editBaselineRef.current;
    const savedConditions = conditions.map(c => ({ ...c }));
    const savedPicks = picks.map(r => ({ kind: r.kind, id: r.id }));
    const savedExclusions = exclusions.map(r => ({ kind: r.kind, id: r.id }));
    savingRef.current = true;
    setBusy(true);
    setSaveError('');
    unsaved.release();
    const checkController = new AbortController();
    saveCheckAbortRef.current?.abort();
    saveCheckAbortRef.current = checkController;
    try {
      const checkSeq = ++loadSeqRef.current;
      const latestData = await mistApiRequest(`/api/mist/workspaces/${encodeURIComponent(targetWorkspaceId)}/team-scopes`, { signal: checkController.signal });
      if (!isTokenCurrent(token) || workspaceIdRef.current !== targetWorkspaceId || teamIdRef.current !== targetTeamId || !canEditRef.current || checkController.signal.aborted) return;
      const latestRows: Row[] = Array.isArray(latestData?.teams) ? latestData.teams : [];
      if (checkSeq === loadSeqRef.current) setRows(latestRows);
      const latestRow = latestRows.find(row => row.id === targetTeamId);
      if (baseline && baseline.teamId === targetTeamId && (!latestRow || scopeFingerprint(latestRow.scope) !== baseline.fingerprint)) {
        unsaved.restore();
        setConflict(SCOPE_CONFLICT_MESSAGE);
        setSaveError('');
        return;
      }
      await runWithLock({ type: 'teamScope.save', payload: { ...input, ...(note.trim() ? { note: note.trim() } : {}) } } as any, token);
      if (!isTokenCurrent(token) || workspaceIdRef.current !== targetWorkspaceId) return;
      editRevisionRef.current = null;
      syncBaselineTeamRef.current = targetTeamId;
      setNote('');
      setConflict('');
      setSaveError('');
      setInitialSnapshot({ teamId: targetTeamId, snapshot: draftSnapshot(savedConditions, savedPicks, savedExclusions, '') });
      await load();
    }
    catch (failure) {
      if (isTokenCurrent(token) && !checkController.signal.aborted) {
        const errObj = failure as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
        if (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') {
          consumedRevisionRef.current = undefined;
          const liveNow = validRevision(workspace.getLiveRevision?.());
          if (liveNow !== undefined) renderedRevisionRef.current = renderedRevisionRef.current === undefined ? liveNow : Math.max(renderedRevisionRef.current, liveNow);
          editRevisionRef.current = captureRevision();
        }
        unsaved.restore();
        setSaveError(failure instanceof Error ? failure.message : '小组范围未保存');
      }
    }
    finally {
      if (saveCheckAbortRef.current === checkController) saveCheckAbortRef.current = null;
      if (isTokenCurrent(token)) { savingRef.current = false; setBusy(false); }
    }
  };
  return <>
    {onReturnToTeam && team && <Button variant="quiet" size="sm" disabled={busy} onClick={() => unsaved.guard(() => onReturnToTeam(team.id))}>{uiText('返回小组')}</Button>}
    <FormSection title={uiText('小组范围')}>
      {rows === null && <Skeleton height={64} />}
      {error && <FailureNotice title="小组范围读取失败" detail={error} retry={() => void load()} retryLabel="重新读取" />}
      {conflict && !team && <Banner tone="warn" title={uiText(conflict)} preserveTitle actions={<Button size="sm" variant="quiet" onClick={() => { setConflict(''); setSaveError(''); void load(); }}>{uiText('重新读取')}</Button>} />}
      {rows && !rows.length && !error && <p className="mist-note">{uiText('本公司还没有在用的小组。')}</p>}
      {rows?.map(row => {
        const rowOwnRestricted = Boolean(isRestrictedScope && Object.prototype.hasOwnProperty.call(access?.teamViews ?? {}, row.id));
        const rowReadOnly = rowOwnRestricted || hasOutOfScopeExistingScope(row);
        return <SettingRow key={row.id} title={row.name} preserveTitle description={countText(row.counts)} preserveDescription
          control={<Button size="sm" aria-pressed={row.id === teamId} disabled={busy} variant={row.id === teamId ? 'secondary' : 'quiet'} onClick={() => selectTeam(row)}>{uiText(canEdit && !rowReadOnly ? '调整范围' : '查看范围')}</Button>} />;
      })}
    </FormSection>
    {team && <FormSection title={`${team.name} · ${uiText('范围条件')}`}>
      <div className="mist-col" style={{gap:20}}>
      {conflict && <Banner tone="warn" title={uiText(conflict)} preserveTitle actions={<Button size="sm" variant="quiet" disabled={busy} onClick={() => unsaved.guard(() => edit(team))}>{uiText('重新读取')}</Button>} />}
      {saveError && !conflict && <Banner tone="bad" title={uiText(saveError)} preserveTitle />}
      <fieldset className="mist-form-lock" disabled={formLocked}><div className="mist-col" style={{gap:20}}>
      {conditions.map((c, index) => {
        const rowLocked = formLocked || isOutOfScopeCustomer(c.customerId);
        return <FormGrid key={conditionKeys.keys[index]} cols={3}>
        <Field label={uiText('客户')}><Select aria-label={uiText(`条件 ${index + 1} 客户`)} value={c.customerId} disabled={rowLocked} options={customerOptionsFor(c.customerId)} onChange={event => { ensureEditRevision(); setConditions(list => list.map((x, i) => i === index ? { ...x, customerId: event.target.value } : x)); }} /></Field>
        <Field label={uiText('业务线')}><Select aria-label={uiText(`条件 ${index + 1} 业务线`)} value={c.line} disabled={rowLocked} options={[{ value: '', label: '不限' }, { value: 'fabric', label: '面料' }, { value: 'garment', label: '成衣' }]} onChange={event => { ensureEditRevision(); setConditions(list => list.map((x, i) => i === index ? { ...x, line: event.target.value } : x)); }} /></Field>
        <Field label={uiText('季节')}><TextInput aria-label={uiText(`条件 ${index + 1} 季节`)} value={c.season} placeholder="SS27" disabled={rowLocked} onChange={event => { ensureEditRevision(); setConditions(list => list.map((x, i) => i === index ? { ...x, season: event.target.value } : x)); }} /></Field>
        {(canReadSuppliers || !!c.supplierId) && <Field label={uiText('供应商 / 工厂')}><Select aria-label={uiText(`条件 ${index + 1} 供应商`)} value={c.supplierId} disabled={rowLocked || !canReadSuppliers} options={supplierOptionsFor(c.supplierId)} onChange={event => { ensureEditRevision(); setConditions(list => list.map((x, i) => i === index ? { ...x, supplierId: event.target.value } : x)); }} /></Field>}
        {effectiveCanEdit && <Field label={uiText('操作')}><Button size="sm" variant="quiet" icon={Trash2} disabled={rowLocked} data-ai-sensitive="false" onClick={() => { ensureEditRevision(); conditionKeys.removeAt(index); setConditions(list => list.filter((_, i) => i !== index)); }}>{uiText('删除条件')}</Button></Field>}
      </FormGrid>;
      })}
      {effectiveCanEdit && <Button size="sm" style={{alignSelf:"flex-start"}} icon={Plus} disabled={formLocked} data-ai-guide="team-scopes.add-condition" data-ai-guide-label={uiText('添加条件')} data-ai-sensitive="false" onClick={() => { ensureEditRevision(); setConditions(list => [...list, { ...blank(), ...(isRestrictedScope && baseCustomers.length === 1 ? { customerId: baseCustomers[0].value } : {}) }]); }}>{uiText('添加条件')}</Button>}
      {refPicker('手选业务', picks, setPicks)}
      {refPicker('排除', exclusions, setExclusions)}
      </div></fieldset>
      <div className="mist-col" aria-live="polite" style={{ gap: 6 }}>
        <b>{uiText('当前匹配')}</b>
        {preview ? <><span>{countText(preview.counts)}</span>
          {KINDS.some(kind => preview.readonlyCounts?.[kind]) && <small className="mist-muted">{ui`只读带出：${countText(preview.readonlyCounts)}`}</small>}
          {(preview.warnings ?? []).map(text => <Banner key={text} tone="warn" title={uiText(text)} preserveTitle />)}
          {!!preview.items?.length && <span className="mist-row" style={{ flexWrap: 'wrap', gap: 6 }}>{preview.items.slice(0, 30).map(item => <Pill key={item.kind + item.id} preserveLabel tone={item.access === 'readonly' ? 'neutral' : 'accent'}>{`${uiText(KIND_LABEL[item.kind])} ${item.code || item.name}`}</Pill>)}{preview.items.length > 30 && <small className="mist-muted">{uiText(`等 ${preview.items.length} 项`)}</small>}</span>}
        </> : <small className="mist-muted">{uiText(previewError || '正在匹配')}</small>}
      </div>
      {effectiveCanEdit && <fieldset className="mist-form-lock" disabled={formLocked}><div className="mist-row" style={{alignItems:'end'}}>
        <Field label={uiText('调整说明')}><TextInput aria-label={uiText('调整说明')} value={note} disabled={formLocked} onChange={event => { ensureEditRevision(); setNote(event.target.value); }} /></Field>
        <Button variant="primary" loading={busy} disabled={formLocked} data-ai-sensitive="true" onClick={() => void save()}>{uiText('保存范围')}</Button>
      </div></fieldset>}
      {!!team.scope?.history?.length && <div className="mist-col"><b>{uiText('调整记录')}</b>{team.scope.history.slice(0, 20).map(h => <small key={h.at + h.summary}>{businessWhen(h.at)} · {h.actorName} · {uiText(h.summary)}{h.note ? ' · ' + h.note : ''}</small>)}</div>}
      </div>
    </FormSection>}
    {unsaved.dialog}
  </>;
}
