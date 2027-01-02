import React from 'react';
import { interfaceLocale, uiText } from '../../../../../services/interfaceLanguage';
import { Banner, Button, Card, CardBody, CardHeader, Checkbox, Dialog, EmptyState, FormGrid, Pill, TextLink, Timeline, UploadZone } from '../../../../../components/mist';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { useNav } from '../../nav';
import { useRouteDraft, useRouteScope } from './useRouteDraft';
import { useRecordFileUpload } from './fulfillmentKit';
import { businessEventText } from '../businessNames';
import { createMarketState, type MarketCampaign, type MarketCommand, type MarketLookbook, type MarketState, type MarketTrend } from '../../../../../server/src/shared/mistMarket';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import { ImageRoleTag, imageRole, imageUploadTitle } from './PrimaryImage';
import { withPrimaryImage } from '../../../../../server/src/shared/mistPrimaryImage';
import { downloadModuleCsv, ModuleEditorDialog, ModuleEditorPage, type ModuleEditorSpec, type ModuleField, type ModuleValues } from './ModuleWorkbench';
import { FileName } from '../../runtime/files';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { useUnsavedGuard } from './useUnsavedGuard';
import { isRevisionConflictError } from './useRevisionLock';
import { View } from '../../../../../types';
import { visibleEntityEvents } from '../../runtime/eventVisibility';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';

export const marketLabels: Record<string, string> = {
  active: '使用中', archived: '已归档', Archived: '已归档', blocked: '已停用',
  garment: '成衣', fabric: '面料', trimming: '辅料',
  Customer: '客户', Supplier: '供应商', Agent: '代理商', Partner: '合作伙伴', Government: '政府机构', Internal: '内部', Other: '其他',
  Draft: '草稿', Sent: '已线下交付', Accepted: '客户已接受', Rejected: '客户未接受', Expired: '已过期',
  Planning: '计划中', Active: '进行中', Closed: '已关闭', Planned: '计划中', Ongoing: '展会中',
  Completed: '已完成', Cancelled: '已取消', Paused: '已暂停',
  New: '新线索', Contacted: '已联系', Qualified: '已确认需求', Following: '跟进中', Converted: '已转化', Lost: '已流失',
  Prepared: '资料已准备', pending: '待审批', approved: '审批通过', rejected: '审批退回',
};

export function preferredMarketCurrency(state: MistState | null, source?: string) {
  const value = source?.trim().toUpperCase();
  const fallback = state?.settings.companyProfile?.defaultCurrency?.trim().toUpperCase();
  return value && /^[A-Z]{3}$/.test(value) ? value : fallback && /^[A-Z]{3}$/.test(fallback) ? fallback : 'USD';
}

export const marketLabel = (value: string) => Object.hasOwn(marketLabels, value) ? marketLabels[value] : value;
export const marketOpts = (values: string[]) => values.map(value => ({ value, label: marketLabel(value) }));
export const marketField = (key: string, label: string, extra: Partial<ModuleField> = {}): ModuleField => ({ key, label, ...extra });
export const marketText = (v: ModuleValues, k: string) => String(v[k] ?? '');
export const isMarketRevisionConflict = (error: unknown): boolean =>
  isRevisionConflictError(error);
export const marketFormValues = (r: object): ModuleValues => Object.fromEntries(Object.entries(r).filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v))) as ModuleValues;
export const marketCsv = (name: string, headers: string[], rows: unknown[][]) => downloadModuleCsv(name + '.csv', headers, rows);
export const marketStatus = (value: string) => (
  <Pill tone={['active', 'Accepted', 'Completed', 'Converted', 'Prepared', 'approved'].includes(value) ? 'ok' : ['blocked', 'Rejected', 'Lost', 'rejected'].includes(value) ? 'bad' : ['pending', 'Sent', 'Active', 'Following'].includes(value) ? 'accent' : 'neutral'}>
    {marketLabel(value)}
  </Pill>
);

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
const maxValidRevision = (...values: unknown[]): number | undefined => {
  let best: number | undefined;
  for (const v of values) {
    const rev = validRevision(v);
    if (rev !== undefined && (best === undefined || rev > best)) best = rev;
  }
  return best;
};

export function useMarket() {
  const w = useMistWorkspace(), session = useMistSession(), nav = useNav(), scope = useRouteScope();
  const market = (w.state as typeof w.state & { market?: MarketState })?.market || createMarketState({ id: () => '', now: '', actorName: '' }, {});
  const command = async (c: MarketCommand, options?: { expectedRevision?: number }) => {
    if (!scope.isCurrent()) throw new Error('页面目标已变更，请重新打开操作');
    const expectedRevision = validRevision(options?.expectedRevision);
    const r = await (expectedRevision !== undefined ? w.run(c, { expectedRevision }) : w.run(c));
    if (!r.result.id) throw new Error('保存回执未包含业务对象，请核对原请求');
    return r;
  };
  return { ...w, ...nav, go: ((...args: Parameters<typeof nav.go>) => { if (scope.isCurrent()) nav.go(...args); }), session, market, command };
}

export function useMarketOperation() {
  const scope = useRouteScope(), [error, setError] = useRouteDraft(''), [busy, setBusy] = useRouteDraft(false), lock = React.useRef<symbol | null>(null);
  const execute = async (action: () => Promise<unknown>) => {
    if (!scope.isCurrent() || lock.current === scope.version) return;
    const capturedVersion = scope.version;
    lock.current = capturedVersion; setBusy(true); setError('');
    try { await action(); }
    catch (e) { if (scope.isCurrent() && lock.current === capturedVersion) setError(e instanceof Error ? e.message : '操作未完成'); }
    finally {
      if (lock.current === capturedVersion) {
        lock.current = null;
        if (scope.isCurrent()) setBusy(false);
      }
    }
  };
  return { error, busy, execute };
}

export function MarketActionEditor({ spec, onClose }: { spec: ModuleEditorSpec | null; onClose: () => void }) {
  return spec && spec.fields.length > 3 ? <ModuleEditorPage spec={spec} onClose={onClose} /> : <ModuleEditorDialog spec={spec} onClose={onClose} />;
}

export function MarketHistory({ id, domain, bare = false }: { id: string; domain?: 'market.relation'; bare?: boolean }) {
  const { state, market, session } = useMarket();
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const relation = domain === 'market.relation' ? market.relations.find(r => r.id === id) : undefined, sourceIds = relation?.mergedRelationIds || [];
  const ids = new Set([id, ...sourceIds]);
  // Contact commands use canonical parent IDs; the supplier financial stream stays in its own module.
  const events = visibleEntityEvents(
    state,
    e => {
      if (e.entityType === 'customer' && !canReadCustomers) return false;
      if (e.entityType === 'supplier' && !canReadSuppliers) return false;
      if (e.entityType === 'relation' || e.entityType === 'market.relation') {
        if (relation?.supplierId && !relation?.customerId && !canReadSuppliers) return false;
        if (relation?.customerId && !relation?.supplierId && !canReadCustomers) return false;
        if (relation?.supplierId && e.entityId === relation.supplierId && !canReadSuppliers) return false;
      }
      return ids.has(e.entityId)
        || (canReadCustomers && !!relation?.customerId && e.entityType === 'customer' && e.entityId === relation.customerId)
        || (canReadSuppliers && !!relation?.supplierId && e.entityType === 'relation' && e.entityId === relation.supplierId);
    },
    { canReadCustomers, canReadSuppliers },
  );
  const timeline = <Timeline events={events.map(e => { const at = new Date(e.at); return { who: e.actor, when: Number.isFinite(at.getTime()) ? at.toLocaleString(interfaceLocale(), { timeZone: 'Asia/Shanghai', hour12: false }) : (e.at || '—'), text: businessEventText(e.text) }; })} />;
  return bare ? timeline : <Card><CardHeader title={uiText("操作记录")} /><CardBody>{timeline}</CardBody></Card>;
}

export function MarketDetailCard({ children, preview = false }: { children: React.ReactNode; preview?: boolean }) {
  const { route } = useNav();
  return preview && route.detail !== 'full' ? <>{uiText(children)}</> : <Card><div className="mist-card-body mist-col">{uiText(children)}</div></Card>;
}

export type MarketAttachmentKind = Extract<MarketCommand, { type: 'market.attachment.set' }>['payload']['kind'];
export type MarketAttachmentsProps = { kind: MarketAttachmentKind; row: { id: string; fileIds: string[] }; locked?: boolean; bare?: boolean };

export function MarketAttachments(props: MarketAttachmentsProps) {
  return <MarketAttachmentEditor key={props.kind + ':' + props.row.id} {...props} />;
}

function MarketAttachmentEditor({ kind, row, locked = false, bare = false }: MarketAttachmentsProps) {
  const rawWs = useMistWorkspace();
  const w = useMarket(), op = useMarketOperation();
  const workspaceScopeKey = JSON.stringify([w.session?.sessionKey ?? '', w.session?.user?.id ?? '', w.workspace?.id ?? '']);
  const workspaceRevision = maxValidRevision(rawWs.getLiveRevision?.(), rawWs.workspace?.revision, w.workspace?.revision);
  const rowFileSig = row.fileIds.join('\0');
  const workspaceRevisionRef = React.useRef<number | undefined>(workspaceRevision);
  const activeWorkspaceScopeRef = React.useRef(workspaceScopeKey);
  const scopeEpochRef = React.useRef(0);
  const lastReceiptRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const listRevisionRef = React.useRef<number | undefined>(workspaceRevision);
  const selfUploadStepsRef = React.useRef(0);
  const prevRowFileSigRef = React.useRef(rowFileSig);
  const computeLiveRevision = () => {
    const fromWorkspace = maxValidRevision(rawWs.getLiveRevision?.(), workspaceRevisionRef.current);
    const fromReceipt = lastReceiptRevisionRef.current;
    const candidate = fromWorkspace !== undefined && fromReceipt !== undefined ? Math.max(fromWorkspace, fromReceipt) : (fromReceipt ?? fromWorkspace);
    const consumed = consumedRevisionRef.current;
    if (candidate !== undefined && consumed !== undefined && candidate <= consumed) return undefined;
    return candidate;
  };
  const noteReceiptRevision = (receipt: unknown, usedRevision: number | undefined) => {
    if (usedRevision === undefined && workspaceRevisionRef.current === undefined) return;
    const nextRev = validRevision((receipt as { revision?: unknown } | null)?.revision);
    if (nextRev !== undefined) {
      lastReceiptRevisionRef.current = lastReceiptRevisionRef.current === undefined ? nextRev : Math.max(lastReceiptRevisionRef.current, nextRev);
      if (consumedRevisionRef.current !== undefined && nextRev > consumedRevisionRef.current) consumedRevisionRef.current = undefined;
      return;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined ? usedRevision : Math.max(consumedRevisionRef.current, usedRevision);
    }
  };
  React.useLayoutEffect(() => {
    workspaceRevisionRef.current = workspaceRevision;
    const scopeChanged = activeWorkspaceScopeRef.current !== workspaceScopeKey;
    if (scopeChanged) {
      activeWorkspaceScopeRef.current = workspaceScopeKey;
      scopeEpochRef.current += 1;
      lastReceiptRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      selfUploadStepsRef.current = 0;
    }
    if (workspaceRevision !== undefined && consumedRevisionRef.current !== undefined && workspaceRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
    if (scopeChanged || prevRowFileSigRef.current !== rowFileSig) {
      prevRowFileSigRef.current = rowFileSig;
      listRevisionRef.current = computeLiveRevision();
      selfUploadStepsRef.current = 0;
    } else if (listRevisionRef.current === undefined) {
      listRevisionRef.current = computeLiveRevision();
      selfUploadStepsRef.current = 0;
    }
  }, [workspaceScopeKey, workspaceRevision, rowFileSig]);
  // Uploading advances the workspace, so advance expectedRevision only when the delta equals our own uploads.
  const save = async (fileIds: string[]) => {
    const boundWsScope = activeWorkspaceScopeRef.current;
    const boundEpoch = scopeEpochRef.current;
    const liveCurrent = () => maxValidRevision(rawWs.getLiveRevision?.(), rawWs.workspace?.revision, w.workspace?.revision) ?? computeLiveRevision();
    const baseRevision = validRevision(listRevisionRef.current ?? computeLiveRevision());
    const liveNow = liveCurrent();
    const steps = selfUploadStepsRef.current;
    const expectedRevision = baseRevision !== undefined && steps > 0 && liveNow === baseRevision + steps ? liveNow : baseRevision;
    try {
      const receipt = await w.command(
        { type: 'market.attachment.set', payload: { kind, id: row.id, fileIds } },
        expectedRevision === undefined ? undefined : { expectedRevision },
      );
      if (scopeEpochRef.current === boundEpoch && activeWorkspaceScopeRef.current === boundWsScope) {
        selfUploadStepsRef.current = 0;
        noteReceiptRevision(receipt, expectedRevision);
        listRevisionRef.current = liveCurrent();
      }
      return receipt;
    } catch (err) {
      if (isRevisionConflictError(err) && scopeEpochRef.current === boundEpoch && activeWorkspaceScopeRef.current === boundWsScope) {
        consumedRevisionRef.current = undefined;
        selfUploadStepsRef.current = 0;
        listRevisionRef.current = liveCurrent();
      }
      throw err;
    }
  };
  const upload = useRecordFileUpload(
    row.fileIds,
    locked ? undefined : added => save([...new Set([...row.fileIds, ...added])]),
    () => { selfUploadStepsRef.current += 1; },
  );
  const staged = upload.staged.map(file => file.id), ids = [...new Set([...row.fileIds, ...staged])];
  const hasPending = Boolean(w.pending || w.pendingCreate);
  const busy = op.busy || upload.busy || w.saving, canChange = !locked && !busy && !hasPending;
  const retry = staged.length > 0 && !locked && !hasPending;
  const replace = async (fileIds: string[]) => { await save(fileIds); upload.clearStaged(); };
  const canReadCustomers = !w.session || typeof w.session.hasPermission !== 'function' || w.session.hasPermission('relations:read');
  const canReadSuppliers = !w.session || typeof w.session.hasPermission !== 'function' || w.session.hasPermission('suppliers:read');
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskFileName = React.useCallback(
    (name: string) => (hiddenNames.length ? replaceHiddenCounterpartyNames(name, hiddenNames) : name),
    [hiddenNames],
  );
  const content = <>
    {upload.owned && !w.saving && <Banner tone="warn" title={uiText('附件上传结果待核对')} actions={<Button disabled={busy || locked} onClick={() => void op.execute(upload.verify)}>{uiText('核对并关联')}</Button>} />}
    {!upload.owned && (upload.failure || op.error) && <Banner tone="bad" title={uiText("附件未保存")} actions={retry ? <Button size="sm" disabled={busy} onClick={() => void op.execute(() => upload.add([]))}>{uiText("重试关联已上传附件")}</Button> : undefined}>{upload.failure || op.error}</Banner>}
    {ids.map(id => { const f = w.state?.files.find(f => f.id === id), role = kind === 'product' ? imageRole(w.state?.files, ids, id) : undefined; const masked = f ? maskFileName(f.name) : ''; const safeFile = f ? { ...f, name: masked } : null; return f && safeFile ? <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }} key={id}><FileName file={f} files={ids.map(x => w.state?.files.find(y => y.id === x))} formatName={maskFileName} label={staged.includes(id) ? `${masked} · ${uiText('待关联')}` : masked} />{kind === 'product' && <ImageRoleTag files={w.state?.files} ids={ids} id={id} />}<span className="mist-spacer" />{canChange && role === 'supplement' && <TextLink data-ai-sensitive="true" onClick={() => void op.execute(() => replace(withPrimaryImage(ids, id)))}>{uiText("设为主图")}</TextLink>}<TextLink onClick={() => void op.execute(() => w.downloadFile(safeFile))}>{uiText("下载")}</TextLink>{canChange && <TextLink onClick={() => void op.execute(() => replace(ids.filter(x => x !== id)))}>{uiText("移除")}</TextLink>}</div> : <p key={id}>{uiText("附件暂不可用")}</p>; })}
    {!locked && <UploadZone disabled={!canChange} title={uiText(busy ? '附件处理中' : kind === 'product' ? imageUploadTitle(w.state?.files, ids) : '选择实际文件上传')} onFiles={files => { if (canChange) void op.execute(() => upload.add(files)); }} />}
  </>;
  return bare ? <div className="mist-col" style={{ gap: 10 }}>{content}</div> : <Card><CardHeader title={uiText("附件与凭据")} /><CardBody>{content}</CardBody></Card>;
}

export function MarketProductLinks({ kind, row, canWrite }: { kind: 'trend' | 'campaign' | 'lookbook'; row: MarketTrend | MarketCampaign | MarketLookbook; canWrite: boolean }) {
  const w = useMarket(), op = useMarketOperation(), [open, setOpen] = useRouteDraft(false), [selected, setSelected] = useRouteDraft<string[]>(() => [...row.productIds]);
  const workspaceScopeKey = JSON.stringify([w.session?.sessionKey ?? '', w.session?.user?.id ?? '', w.workspace?.id ?? '']);
  const scopeKey = JSON.stringify([workspaceScopeKey, kind, row.id]);
  const workspaceRevision = maxValidRevision(w.getLiveRevision?.(), w.workspace?.revision);
  const workspaceRevisionRef = React.useRef<number | undefined>(workspaceRevision);
  const activeWorkspaceScopeRef = React.useRef(workspaceScopeKey);
  const activeScopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const lastReceiptRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const dialogRevisionRef = React.useRef<number | undefined>(undefined);
  const dialogCapturedRef = React.useRef(false);
  const computeLiveRevision = () => {
    const fromWorkspace = maxValidRevision(w.getLiveRevision?.(), workspaceRevisionRef.current);
    const fromReceipt = lastReceiptRevisionRef.current;
    const candidate = fromWorkspace !== undefined && fromReceipt !== undefined ? Math.max(fromWorkspace, fromReceipt) : (fromReceipt ?? fromWorkspace);
    const consumed = consumedRevisionRef.current;
    if (candidate !== undefined && consumed !== undefined && candidate <= consumed) return undefined;
    return candidate;
  };
  const noteReceiptRevision = (receipt: unknown, usedRevision: number | undefined) => {
    if (usedRevision === undefined && workspaceRevisionRef.current === undefined) return;
    const nextRev = validRevision((receipt as { revision?: unknown } | null)?.revision);
    if (nextRev !== undefined) {
      lastReceiptRevisionRef.current = lastReceiptRevisionRef.current === undefined ? nextRev : Math.max(lastReceiptRevisionRef.current, nextRev);
      if (consumedRevisionRef.current !== undefined && nextRev > consumedRevisionRef.current) consumedRevisionRef.current = undefined;
      return;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined ? usedRevision : Math.max(consumedRevisionRef.current, usedRevision);
    }
  };
  React.useLayoutEffect(() => {
    workspaceRevisionRef.current = workspaceRevision;
    const wsChanged = activeWorkspaceScopeRef.current !== workspaceScopeKey;
    const scopeChanged = activeScopeRef.current !== scopeKey;
    if (wsChanged) {
      activeWorkspaceScopeRef.current = workspaceScopeKey;
      lastReceiptRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
    }
    if (workspaceRevision !== undefined && consumedRevisionRef.current !== undefined && workspaceRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
    if (scopeChanged) {
      activeScopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      dialogRevisionRef.current = undefined;
      dialogCapturedRef.current = false;
      setOpen(false);
      return;
    }
    if (!open) {
      dialogRevisionRef.current = undefined;
      dialogCapturedRef.current = false;
    } else if (!dialogCapturedRef.current) {
      dialogRevisionRef.current = computeLiveRevision();
      dialogCapturedRef.current = true;
    }
  }, [workspaceScopeKey, scopeKey, workspaceRevision, open]);
  const allowed = w.market.products.filter(p => (kind !== 'trend' || p.category === 'fabric') && (p.status === 'active' || row.productIds.includes(p.id)));
  const canWriteRef = React.useRef(canWrite);
  canWriteRef.current = canWrite;
  const hasPending = Boolean(w.pending || w.pendingCreate);
  const canOpenProducts = !w.session?.canAccessView || w.session.canAccessView(View.Products);
  const dirty = canWrite && !hasPending && open && stableJson([...selected].sort()) !== stableJson([...row.productIds].sort());
  const unsaved = useUnsavedGuard({ dirty });
  const closeDialogNow = () => {
    unsaved.release();
    dialogRevisionRef.current = undefined;
    dialogCapturedRef.current = false;
    setOpen(false);
  };
  React.useEffect(() => {
    if (!canWrite && open && !op.busy && !w.saving) {
      unsaved.release();
      dialogRevisionRef.current = undefined;
      dialogCapturedRef.current = false;
      setOpen(false);
    }
  }, [canWrite, open, op.busy, w.saving, unsaved.release]);
  const requestCloseDialog = () => {
    if (op.busy) return;
    unsaved.guard(closeDialogNow);
  };
  const openDialog = () => {
    if (!canWrite) return;
    unsaved.restore();
    dialogRevisionRef.current = computeLiveRevision();
    dialogCapturedRef.current = true;
    setSelected([...row.productIds]);
    setOpen(true);
  };
  const save = async () => {
    if (!canWriteRef.current || op.busy || w.saving || hasPending) return;
    const boundWsScope = activeWorkspaceScopeRef.current;
    const boundScope = activeScopeRef.current;
    const boundEpoch = scopeEpochRef.current;
    const expectedRevision = validRevision(dialogRevisionRef.current);
    const opts = expectedRevision !== undefined ? { expectedRevision } : undefined;
    unsaved.release();
    try {
      const receipt = kind === 'trend'
        ? await w.command({ type: 'market.trend.save', payload: { id: row.id, input: { ...(row as MarketTrend), productIds: selected } } }, opts)
        : kind === 'campaign'
          ? await w.command({ type: 'market.campaign.save', payload: { id: row.id, input: { ...(row as MarketCampaign), productIds: selected } } }, opts)
          : await w.command({ type: 'market.lookbook.save', payload: { id: row.id, input: { name: row.name, customerId: (row as MarketLookbook).customerId, productIds: selected, note: row.note, fileIds: row.fileIds } } }, opts);
      if (scopeEpochRef.current === boundEpoch && activeWorkspaceScopeRef.current === boundWsScope) noteReceiptRevision(receipt, expectedRevision);
      if (scopeEpochRef.current === boundEpoch && activeScopeRef.current === boundScope) closeDialogNow();
    } catch (error) {
      if (scopeEpochRef.current === boundEpoch && activeScopeRef.current === boundScope) {
        if (isRevisionConflictError(error) && activeWorkspaceScopeRef.current === boundWsScope) {
          consumedRevisionRef.current = undefined;
          const refreshed = computeLiveRevision();
          if (refreshed !== undefined) dialogRevisionRef.current = refreshed;
        }
        unsaved.restore();
      }
      throw error;
    }
  };
  const canReadCustomers = !w.session || typeof w.session.hasPermission !== 'function' || w.session.hasPermission('relations:read');
  const canReadSuppliers = !w.session || typeof w.session.hasPermission !== 'function' || w.session.hasPermission('suppliers:read');
  const hiddenProductNames = React.useMemo(
    () => collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskProductName = (name?: string) => (name && hiddenProductNames.length ? replaceHiddenCounterpartyNames(name, hiddenProductNames) : name || '');
  return <><div className="mist-row mist-module-actions">{row.productIds.map(id => { const rawName = w.market.products.find(p => p.id === id)?.name; const label = rawName ? maskProductName(rawName) : uiText('产品档案'); return canOpenProducts ? <Button key={id} onClick={() => w.go('products', id)}>{label}</Button> : <Pill key={id} tone="neutral" preserveLabel>{label}</Pill>; })}{canWrite && <Button onClick={openDialog}>{uiText("管理关联产品")}</Button>}</div><Dialog open={open && canWrite} title={uiText("管理关联产品")} onClose={requestCloseDialog} footer={<><Button disabled={op.busy} onClick={requestCloseDialog}>{uiText(hasPending ? "关闭" : "取消")}</Button><Button variant="primary" loading={op.busy} disabled={!canWrite || op.busy || w.saving || hasPending} onClick={() => void op.execute(save)}>{uiText("保存关联")}</Button></>}>{op.error && <Banner tone="bad" title={uiText("关联未保存")} preserveText>{uiText(op.error)}</Banner>}{allowed.length ? <FormGrid cols={1}>{allowed.map(p => <Checkbox key={p.id} label={`${p.sku} · ${maskProductName(p.name)}${p.status === 'archived' ? uiText('（已归档）') : ''}`} preserveLabel checked={selected.includes(p.id)} disabled={!canWrite || op.busy || w.saving || hasPending || (p.status === 'archived' && !selected.includes(p.id))} onChange={checked => setSelected(ids => checked ? [...ids, p.id] : ids.filter(id => id !== p.id))} />)}</FormGrid> : <EmptyState title={uiText("没有可关联的产品")} description={uiText("先建立产品档案后再选择。")} />}</Dialog>{unsaved.dialog}</>;
}
