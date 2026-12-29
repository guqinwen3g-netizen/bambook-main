import React from 'react';
import { createEmptyMistStateShell } from '../../../../server/src/shared/mistWorkspacePure';
import { stableJson } from '../../../../server/src/shared/stableJson';
import type { MistCommand, MistWorkspaceEnvelope } from '../../../../server/src/shared/mistWorkspace';
import type { CompanySettingsSnapshot } from '../../../../server/src/platform/companySettings';
import { platformAdminApi } from '../runtime/platformAdmin';
import { useMistSession } from '../runtime/auth';
import { MistWorkspaceScope, useMistWorkspace } from '../runtime/workspace';
import { SettingsPage } from './SettingsPage';

/** Company settings retain the existing form; the platform API returns only configuration and its history. */
export function PlatformCompanySettingsPage() {
  const session = useMistSession(), parent = useMistWorkspace();
  const companyId = session.user?.platformCompany?.companyId;
  const key = `${session.sessionKey}:${companyId ?? ''}`, current = React.useRef(key); current.current = key;
  const [data, setData] = React.useState<{ key: string; snapshot: CompanySettingsSnapshot } | null>(null);
  const [loading, setLoading] = React.useState(true), [saving, setSaving] = React.useState(false), [error, setError] = React.useState('');
  const savingRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  const opEpochRef = React.useRef(0);
  const refreshSeqRef = React.useRef(0);
  const refreshAbortRef = React.useRef<AbortController | null>(null);
  const pendingRequestRef = React.useRef<{ fingerprint: string; requestId: string } | null>(null);
  const active = data?.key === key ? data.snapshot : null;
  const snapshot = React.useRef(active); snapshot.current = active;
  const refresh = React.useCallback(async (signal?: AbortSignal) => {
    refreshAbortRef.current?.abort();
    const ownController = signal ? null : new AbortController();
    const effectiveSignal = signal ?? ownController!.signal;
    refreshAbortRef.current = ownController;
    const seq = ++refreshSeqRef.current;
    if (!companyId) {
      if (mountedRef.current && current.current === key && refreshSeqRef.current === seq && !effectiveSignal.aborted) {
        setLoading(false);
        setError('');
      }
      return;
    }
    const scope = key; setLoading(true); setError('');
    try {
      const result = await platformAdminApi.companySettings(companyId, effectiveSignal);
      if (result.snapshot?.companyId !== companyId) throw new Error('公司范围不一致，请重新读取');
      if (mountedRef.current && current.current === scope && refreshSeqRef.current === seq && !effectiveSignal.aborted) setData({ key: scope, snapshot: result.snapshot });
    } catch (failure) {
      if (mountedRef.current && current.current === scope && refreshSeqRef.current === seq && !effectiveSignal.aborted) setError(failure instanceof Error ? failure.message : '公司设置读取失败');
    } finally {
      if (refreshAbortRef.current === ownController) refreshAbortRef.current = null;
      if (mountedRef.current && current.current === scope && refreshSeqRef.current === seq && !effectiveSignal.aborted) setLoading(false);
    }
  }, [companyId, key]);
  React.useEffect(() => {
    mountedRef.current = true;
    opEpochRef.current++;
    savingRef.current = false;
    pendingRequestRef.current = null;
    setData(null);
    setSaving(false);
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => {
      mountedRef.current = false;
      opEpochRef.current++;
      refreshSeqRef.current++;
      savingRef.current = false;
      pendingRequestRef.current = null;
      refreshAbortRef.current?.abort();
      refreshAbortRef.current = null;
      controller.abort();
    };
  }, [refresh]);
  const run = async (command: MistCommand, options?: { expectedRevision?: number }) => {
    if (command.type !== 'settings.update' || !companyId || !snapshot.current) throw new Error('公司设置尚未就绪');
    if (savingRef.current) throw new Error('正在保存，请勿重复提交');
    const expectedRevision = options?.expectedRevision ?? snapshot.current.revision;
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision > snapshot.current.revision) throw new Error('编辑版本无效，请重新打开后核对');
    const scope = key;
    const token = ++opEpochRef.current;
    const fingerprint = stableJson({ companyId, expectedRevision, patch: command.payload });
    const requestId = pendingRequestRef.current?.fingerprint === fingerprint
      ? pendingRequestRef.current.requestId
      : crypto.randomUUID();
    pendingRequestRef.current = { fingerprint, requestId };
    savingRef.current = true;
    setSaving(true); setError('');
    try {
      const input = { requestId, expectedRevision, patch: command.payload };
      const result = await platformAdminApi.saveCompanySettings(companyId, input);
      if (result.snapshot?.companyId !== companyId || result.receipt?.requestId !== input.requestId || result.receipt.revision !== input.expectedRevision + 1 || result.snapshot.revision < result.receipt.revision) throw new Error('保存回执不一致，请重新读取核对');
      pendingRequestRef.current = null;
      if (mountedRef.current && opEpochRef.current === token && current.current === scope) {
        refreshSeqRef.current++;
        refreshAbortRef.current?.abort();
        refreshAbortRef.current = null;
        setLoading(false);
        setData({ key: scope, snapshot: result.snapshot });
      }
      return result.receipt;
    } catch (e: any) {
      const status = typeof e?.status === 'number' ? e.status : 0;
      const settled = status >= 400 && status < 500 && status !== 408 && status !== 429 && e?.code !== 'REQUEST_CONFLICT';
      if (settled && pendingRequestRef.current?.requestId === requestId) pendingRequestRef.current = null;
      throw e;
    } finally { if (mountedRef.current && opEpochRef.current === token) { savingRef.current = false; setSaving(false); } }
  };
  const state = React.useMemo(() => {
    if (!active) return null;
    const empty = createEmptyMistStateShell(session.user?.displayName ?? '');
    empty.settings = { ...empty.settings, ...active.settings }; empty.events = active.events;
    return empty;
  }, [active, session.user?.displayName]);
  const workspace: MistWorkspaceEnvelope | null = active && state ? { id: active.workspaceId ?? `settings:${active.companyId}`, ownerId: active.ownerId ?? '', name: active.settings.workspaceName, revision: active.revision, state, access: { role: 'owner', canManageMembers: false, hidden: [] } } : null;
  return <MistWorkspaceScope value={{ ...parent, state, workspace, workspaces: [], loading, saving, error, pending: null, pendingCreate: null, commandRecovery: null, run, refresh: () => refresh() }}><SettingsPage /></MistWorkspaceScope>;
}
