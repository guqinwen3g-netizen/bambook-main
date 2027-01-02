import { MaterialDeliveryPanel } from './MaterialDeliveryPanel';
import React from 'react';
import { Banner, Button, CardHeader, Dialog, EmptyState, Facts, Field, FormGrid, Mono, Select, TextArea, TextInput, useToast } from '../../../../components/mist';
import type { MistOrder, MistOrderLine } from '../../../../server/src/shared/mistWorkspace';
import { effectiveInternalMetres, garmentMaterialBlocker, materialDeliveryRows, internalFabricCandidates, internalFabricRemaining, normalizeInternalMetres, type InternalFabricCandidate } from '../../../../server/src/shared/mistInternalFabric';
import { uiText, uiUnit } from '../../../../services/interfaceLanguage';
import { useMistWorkspace } from '../runtime/workspace';
import { useOptionalMistSession } from '../runtime/auth';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { workspaceMembers } from '../runtime/members';
import { orderLocked } from './OrderTermination';
import type { ClosableLine } from '../../../../server/src/shared/mistOrderClosure';
import { isOrderWritableInScope } from './modules/PricingPage';
import { maxValidRevision, useRevisionLock, validRevision, type RevisionLockSnapshot } from './modules/useRevisionLock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';

type Props = { order: MistOrder; line: MistOrderLine; go: (view: string, id?: string, target?: Record<string, string | undefined>) => void };
export function sumMetres(values: string[]): string {
  const value = values.reduce((sum, raw) => {
    const text = typeof raw === 'string' ? raw.trim() : String(raw ?? '').trim();
    if (!/^\d+(?:\.\d+)?$/.test(text)) return sum;
    const [whole, fraction = ''] = text.split('.');
    const carry = fraction.length > 4 && Number(fraction[4]) >= 5 ? 1n : 0n;
    return sum + BigInt(whole) * 10000n + BigInt(fraction.slice(0, 4).padEnd(4, '0')) + carry;
  }, 0n);
  const fraction = String(value % 10000n).padStart(4, '0').replace(/0+$/, '');
  return String(value / 10000n) + (fraction ? '.' + fraction : '');
}

export function InternalFabricPanel({ order, line, go }: Props) {
  const workspace = useMistWorkspace(), session = useOptionalMistSession(), toast = useToast(), state = workspace.state;
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskText = React.useCallback((raw?: string | null) => {
    if (!raw) return '';
    return hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : raw;
  }, [hiddenNames]);
  const members = workspaceMembers(workspace.workspace, state, session?.user);
  // This projected directory is only for local choices. Each command rechecks current account status on the server.
  const context = { actorId: session?.user?.id, actorName: session?.user?.displayName || '', members: members.map(member => ({ ...member, active: true })) };
  const scope = `${workspace.workspace?.id || ''}:${session?.sessionKey || ''}:${session?.user?.id || ''}:${order.id}:${line.id}`;
  const live = React.useRef(true), lock = React.useRef(false), currentScope = React.useRef(scope); currentScope.current = scope;
  const workspaceRef = React.useRef(workspace); workspaceRef.current = workspace;
  const editSnapRef = React.useRef<RevisionLockSnapshot | null>(null);
  const cancelSnapRef = React.useRef<RevisionLockSnapshot | null>(null);
  const shortSnapRef = React.useRef<RevisionLockSnapshot | null>(null);
  const revLock = useRevisionLock(
    scope,
    validRevision(workspace.workspace?.revision),
    () => {
      editSnapRef.current = null;
      cancelSnapRef.current = null;
      shortSnapRef.current = null;
    },
    workspace.getLiveRevision,
  );
  const [editing, setEditing] = React.useState(false), [cancelling, setCancelling] = React.useState(false), [fabricLineId, setFabricLineId] = React.useState(''), [metres, setMetres] = React.useState(''), [failure, setFailure] = React.useState(''), [busy, setBusy] = React.useState(false);
  const [shortClosing,setShortClosing]=React.useState(false),[shortReason,setShortReason]=React.useState('');
  React.useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const allocation = state?.internalFabricAllocations?.find(row => row.orderId === order.id && row.lineId === line.id), activeAllocation = allocation?.status === 'active' ? allocation : undefined;
  const hasFinished = !!state?.fulfillment.purchases.some(p => p.lineId === line.id && p.kind === 'finished' && p.state !== 'cancelled');
  const hasInternalPlan = !!state?.fulfillment.purchases.some(p => p.lineId === line.id && p.kind === 'processing' && p.state !== 'cancelled') || !!state?.orders.some(o => o.type === 'fabric' && o.governance?.contract.internalSupply?.receiverId === order.ownerId) || !!workspace.workspace?.scopedFabricAccess?.[line.id]?.candidates.length;
  const isGarment = order.type === 'garment' && (!!activeAllocation || !hasFinished && hasInternalPlan);
  const isSource = order.type === 'fabric' && !!order.governance?.contract.internalSupply;
  const rows = state?.internalFabricAllocations?.filter(row => row.fabricOrderId === order.id && row.fabricLineId === line.id && row.status === 'active') || [];
  const blocked = busy || workspace.loading || workspace.saving || !!workspace.pending || !!workspace.pendingCreate || orderLocked(order) || order.governance?.status === 'pending' || order.governance?.changeDraft?.status === 'pending' || (line as ClosableLine).closure?.status === 'closed' || (line as ClosableLine).closure?.status === 'pending';
  const canWrite = !!session?.hasPermission('orders:write') && members.some(member => member.id === session?.user?.id) && (!state || isOrderWritableInScope(order, state, workspace.workspace?.access, session?.user?.id || ''));
  const editDirty = editing && canWrite && !busy && !workspace.pending && !workspace.pendingCreate && (fabricLineId !== (activeAllocation?.fabricLineId || '') || metres !== (activeAllocation?.metres || ''));
  const editUnsaved = useUnsavedGuard({ dirty: editDirty });
  let candidates: InternalFabricCandidate[] = [], candidateError = '', materialBlocker = '', remaining = '', sourceError = '';
  if (state && isGarment) {
    materialBlocker = garmentMaterialBlocker(state, order.id, line.id, context);
    if (canWrite) try { candidates = internalFabricCandidates(state, order.id, line.id, context); } catch (error) { candidateError = error instanceof Error ? error.message : '来源暂不可用'; }
    const access=workspace.workspace?.scopedFabricAccess?.[line.id];
    if(access){candidates=[...new Map([...candidates,...access.candidates].map(c=>[c.fabricLineId,c])).values()];materialBlocker=access.blocker;candidateError='';}
  }
  if (state && isSource) try { remaining = internalFabricRemaining(state, line.id); } catch (error) { sourceError = error instanceof Error ? error.message : '余量暂不可用'; }
  const deliveries = state ? [...new Map([...materialDeliveryRows(state).filter(row => isSource ? !!row.delivery.allocationId && state.fulfillment.purchases.find(p => p.id === row.purchaseId)?.lineId === line.id : row.delivery.lineId === line.id),...(isGarment?workspace.workspace?.scopedFabricAccess?.[line.id]?.deliveries||[]:[])].map(row=>[row.id,row])).values()] : [];
  const physicallyCommitted = deliveries.some(row => row.outstanding !== '0');
  const allocationDeliveries=deliveries.filter(row=>row.delivery.allocationId===activeAllocation?.id&&row.delivery.allocationRevision===activeAllocation?.revision);
  const accepted = Number(sumMetres(allocationDeliveries.map(row => row.accepted))), shortReady = !!state && !!activeAllocation && allocationDeliveries.length > 0 && allocationDeliveries.every(row => row.pending === '0' && row.outstanding === row.accepted) && accepted < Number(activeAllocation.shortClosure?.accepted ?? activeAllocation.metres);
  const canShortClose = canWrite && shortReady && order.ownerId === session?.user?.id;
  const canWriteRef = React.useRef(canWrite);
  const canShortCloseRef = React.useRef(canShortClose);
  canWriteRef.current = canWrite;
  canShortCloseRef.current = canShortClose;
  const shortDirty = shortClosing && canShortClose && !workspace.pending && !workspace.pendingCreate && shortReason.trim() !== '' && !busy;
  const shortUnsaved = useUnsavedGuard({ dirty: shortDirty });
  const requestShortClose = () => {
    if (busy || lock.current || workspace.saving) return;
    shortUnsaved.guard(() => {
      shortSnapRef.current = null;
      setShortClosing(false);
      setShortReason('');
      setFailure('');
    });
  };
  React.useEffect(() => { lock.current = false; editSnapRef.current = null; cancelSnapRef.current = null; shortSnapRef.current = null; setBusy(false); editUnsaved.release(); setEditing(false); setCancelling(false); shortUnsaved.release(); setShortClosing(false); setShortReason(''); setFailure(''); setFabricLineId(''); setMetres(''); }, [scope]);
  React.useEffect(() => {
    if (!canWrite && !busy && !lock.current) {
      editUnsaved.release();
      editSnapRef.current = null;
      setEditing(false);
    }
  }, [canWrite, busy]);
  React.useEffect(() => {
    if ((!canWrite || !activeAllocation) && !busy && !lock.current) {
      cancelSnapRef.current = null;
      setCancelling(false);
    }
  }, [canWrite, activeAllocation, busy]);
  React.useEffect(() => {
    if ((!canShortClose || !activeAllocation) && !busy && !lock.current) {
      shortUnsaved.release();
      shortSnapRef.current = null;
      setShortClosing(false);
    }
  }, [canShortClose, activeAllocation, busy]);
  if (!state || (!isGarment && !isSource)) return null;
  const selected = candidates.find(row => row.fabricLineId === fabricLineId), sourceOrder = state.orders.find(row => row.id === activeAllocation?.fabricOrderId), sourceLine = state.orderLines.find(row => row.id === activeAllocation?.fabricLineId);
  const sourceHint=candidates.find(row=>row.fabricLineId===activeAllocation?.fabricLineId);
  const startEdit = () => { setFailure(''); editUnsaved.restore(); editSnapRef.current = revLock.capture(); setFabricLineId(activeAllocation?.fabricLineId || ''); setMetres(activeAllocation?.metres || ''); setEditing(true); };
  const closeEdit = () => {
    if (busy || lock.current) return;
    editUnsaved.guard(() => {
      editSnapRef.current = null;
      setEditing(false);
      setFailure('');
    });
  };
  const apply = async (cancel: boolean) => {
    if (blocked || lock.current || !canWriteRef.current) return;
    let amount = '';
    if (!cancel) {
      if (!selected) { setFailure('请选择内部面料'); return; }
      try { amount = normalizeInternalMetres(metres); } catch (error) { setFailure(error instanceof Error ? error.message : '请填写有效米数'); return; }
    }
    if (cancel && !activeAllocation) return;
    const snapRef = cancel ? cancelSnapRef : editSnapRef;
    const snap = snapRef.current ?? (snapRef.current = revLock.capture());
    if (!revLock.isCurrent(snap.scope, snap.epoch)) { setFailure('当前上下文已切换，请重新操作'); return; }
    const bound = scope; lock.current = true; setBusy(true); setFailure('');
    const wasEditDirty = !cancel && editDirty;
    if (wasEditDirty) editUnsaved.release();
    try {
      const cmd = cancel
        ? { type: 'order.fabric.cancel' as const, payload: { id: activeAllocation!.id, expectedRevision: activeAllocation!.revision } }
        : { type: 'order.fabric.allocate' as const, payload: { orderId: order.id, lineId: line.id, fabricOrderId: selected!.fabricOrderId, fabricLineId: selected!.fabricLineId, metres: amount, expectedRevision: allocation?.revision || 0 } };
      const receipt = snap.expectedRevision !== undefined
        ? await workspace.run(cmd, { expectedRevision: snap.expectedRevision })
        : await workspace.run(cmd);
      if (live.current && currentScope.current === bound) {
        if (snap.expectedRevision !== undefined || maxValidRevision(workspaceRef.current.getLiveRevision?.(), workspaceRef.current.workspace?.revision) !== undefined) {
          revLock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
        }
        snapRef.current = null;
        editUnsaved.release(); setEditing(false); setCancelling(false); toast(cancel ? '面料分配已取消' : '面料分配已保存');
      }
    } catch (error) {
      if (live.current && currentScope.current === bound) {
        if (wasEditDirty) editUnsaved.restore();
        revLock.refreshOnConflict(snap, error);
        setFailure(error instanceof Error ? error.message : '分配未保存');
      }
    }
    finally { if (live.current && currentScope.current === bound) { lock.current = false; setBusy(false); } }
  };
  const safeEffectiveMetres = (row: Parameters<typeof effectiveInternalMetres>[0]): string | null => {
    try { return effectiveInternalMetres(row); } catch { return null; }
  };
  const allocatedMetresSummary = (() => {
    const vals = rows.map(safeEffectiveMetres);
    if (vals.some(v => v === null)) return null;
    try { return sumMetres(vals as string[]); } catch { return null; }
  })();
  return <section className="mist-col" data-internal-fabric={line.id}>
    <CardHeader title={uiText(isSource ? '成衣分配' : '内部面料')} />
    {(failure || candidateError || sourceError) && <Banner variant="notice" tone="bad" title={uiText('面料分配未完成')}>{failure || candidateError || sourceError}</Banner>}
    {isSource ? <>
      <Facts cols={2} items={[{ label: '接收负责人', value: order.governance?.contract.receiver || uiText('待确认') }, { label: '已分配', value: allocatedMetresSummary === null ? uiText('待核对') : `${allocatedMetresSummary} ${uiUnit('米')}` }, { label: '剩余', value: sourceError ? uiText('待核对') : `${remaining} ${uiUnit('米')}` }]} />
      {rows.length ? rows.map(row => { const destination=workspace.workspace?.scopedFabricDestinations?.[line.id]?.find(item=>item.allocationId===row.id); const targetOrder = state.orders.find(item => item.id === row.orderId), targetLine = state.orderLines.find(item => item.id === row.lineId); const eff = safeEffectiveMetres(row); return <div className="mist-row" key={row.id} style={{ gap: 8, flexWrap: 'wrap' }}><span>{targetOrder?.code || destination?.orderCode || uiText('成衣订单')} · {maskText(targetLine?.style || targetLine?.name || destination?.lineStyle || destination?.lineName) || uiText('条目')}</span><span className="mist-spacer" /><span>{eff === null ? uiText('待核对') : `${eff} ${uiUnit('米')}`}{row.shortClosure ? ` · ${uiText('短结')} ${row.shortClosure.quantity} ${uiUnit('米')}` : ''}</span>{targetOrder&&targetLine&&<Button variant="quiet" onClick={() => go('orders/detail', row.orderId, { orderLineId: row.lineId, section: 'garment' })}>{uiText('查看成衣条目')}</Button>}</div>; }) : <EmptyState compact title={uiText('暂无成衣分配')} />}
    </> : <>
      {activeAllocation && <><Facts cols={2} items={[{ label: '面料订单', value: sourceOrder ? <Mono>{sourceOrder.code}</Mono> : sourceHint?.orderCode || uiText('来源不可用') }, { label: '面料条目', value: sourceLine ? `${maskText(sourceLine.style)} · ${maskText(sourceLine.name)}` : maskText(sourceHint?.lineName) || uiText('来源不可用') }, { label: '本单分配', value: `${activeAllocation.metres} ${uiUnit('米')}` }, ...(activeAllocation.shortClosure?[{label:'短结不补发',value:`${activeAllocation.shortClosure.quantity} ${uiUnit('米')} · ${uiText('实收')} ${activeAllocation.shortClosure.accepted} ${uiUnit('米')}`}]:[]), { label: '来源剩余', value: (() => { try { return `${internalFabricRemaining(state, activeAllocation.fabricLineId)} ${uiUnit('米')}`; } catch { const eff = safeEffectiveMetres(activeAllocation); const remNum = sourceHint ? Number(sourceHint.remaining) : NaN; const effNum = eff !== null ? Number(eff) : NaN; return sourceHint && Number.isFinite(remNum) && Number.isFinite(effNum) ? `${Math.max(0,Math.round((remNum-effNum)*10000)/10000)} ${uiUnit('米')}` : uiText('待核对'); } })() }]} />{sourceOrder&&<Button variant="quiet" onClick={() => go('orders/detail', activeAllocation.fabricOrderId, { orderLineId: activeAllocation.fabricLineId, section: 'fabric' })}>{uiText('查看面料来源')}</Button>}</>}
      {materialBlocker && !orderLocked(order) && <Banner variant="notice" tone="warn" title={uiText('用料待落实')}>{maskText(materialBlocker)}</Banner>}
      {canWrite && !editing && <div className="mist-row" style={{ gap: 8 }}><Button disabled={blocked || physicallyCommitted || !!activeAllocation?.shortClosure || !!candidateError} title={physicallyCommitted ? uiText('已发料，须先退回') : undefined} onClick={startEdit}>{uiText(activeAllocation ? '调整分配' : '分配面料')}</Button>{activeAllocation && <Button variant="quiet" disabled={blocked || physicallyCommitted || !!activeAllocation.shortClosure} title={physicallyCommitted ? uiText('已发料，须先退回') : undefined} onClick={() => { setFailure(''); cancelSnapRef.current = revLock.capture(); setCancelling(true); }}>{uiText('取消分配')}</Button>}{shortReady&&order.ownerId===session?.user?.id&&<Button onClick={()=>{setFailure('');shortUnsaved.restore();shortSnapRef.current=revLock.capture();setShortClosing(true);}} disabled={blocked}>{uiText('确认短料不补发')}</Button>}</div>}
      {editing && <>
        {candidates.length ? <FormGrid><Field label={uiText('内部面料')} required><Select aria-label={uiText('内部面料')} value={fabricLineId} disabled={blocked} placeholder={uiText('选择内部面料')} options={candidates.map(row => ({ value: row.fabricLineId, label: `${row.orderCode} · ${maskText(row.lineName)}`, preserveLabel: true }))} onChange={event => setFabricLineId(event.target.value)} /></Field><Field label={uiText('分配米数')} required><TextInput aria-label={uiText('分配米数')} type="number" min="0.0001" step="0.0001" value={metres} disabled={blocked} onChange={event => setMetres(event.target.value)} /></Field></FormGrid> : <EmptyState compact title={uiText('暂无可用内部面料')} />}
        {selected && <Facts cols={2} items={[{ label: '面料数量', value: `${selected.quantity} ${uiUnit('米')}` }, { label: '可分配', value: `${selected.remaining} ${uiUnit('米')}` }]} />}
        <div className="mist-row" style={{ gap: 8 }}><Button disabled={blocked || !canWrite || !selected} loading={busy} onClick={() => void apply(false)}>{uiText('保存分配')}</Button><Button variant="quiet" disabled={busy} onClick={closeEdit}>{uiText('收起')}</Button></div>
      </>}
      <Dialog open={cancelling} title={uiText('取消面料分配')} onClose={() => { if (!busy) { cancelSnapRef.current = null; setCancelling(false); } }} footer={<><Button disabled={busy} onClick={() => { cancelSnapRef.current = null; setCancelling(false); }}>{uiText('返回')}</Button><Button variant="danger" disabled={blocked || !canWrite} loading={busy} onClick={() => void apply(true)}>{uiText('确认取消分配')}</Button></>}>
        {failure && <Banner tone="bad" title={uiText('取消未完成')}>{failure}</Banner>}{activeAllocation && <Facts items={[{ label: '面料', value: `${sourceOrder?.code || ''} · ${maskText(sourceLine?.style)}` }, { label: '释放米数', value: `${activeAllocation.metres} ${uiUnit('米')}` }]} />}
      </Dialog>
      <Dialog open={shortClosing} title={uiText('确认短料不补发')} onClose={requestShortClose} footer={<><Button disabled={busy || workspace.saving} onClick={requestShortClose}>{uiText('返回')}</Button><Button variant="primary" disabled={blocked||!canShortClose||!shortReason.trim()} loading={busy} onClick={()=>{if(blocked||!canShortCloseRef.current||!activeAllocation||!shortReason.trim()||lock.current)return;const snap=shortSnapRef.current??(shortSnapRef.current=revLock.capture());if(!revLock.isCurrent(snap.scope,snap.epoch)){setFailure('当前上下文已切换，请重新操作');return;}const bound=scope;const wasShortDirty=shortDirty;if(wasShortDirty)shortUnsaved.release();lock.current=true;setBusy(true);setFailure('');const cmd={type:'order.fabric.shortClose' as const,payload:{id:activeAllocation.id,expectedRevision:activeAllocation.revision,reason:shortReason}};void (snap.expectedRevision!==undefined?workspace.run(cmd,{expectedRevision:snap.expectedRevision}):workspace.run(cmd)).then(receipt=>{if(live.current&&currentScope.current===bound){if(snap.expectedRevision!==undefined||maxValidRevision(workspaceRef.current.getLiveRevision?.(),workspaceRef.current.workspace?.revision)!==undefined){revLock.recordReceipt(snap.expectedRevision,receipt,snap.scope,snap.epoch);}shortSnapRef.current=null;shortUnsaved.release();setShortClosing(false);setShortReason('');toast('已登记不补发');}}).catch(error=>{if(live.current&&currentScope.current===bound){if(wasShortDirty)shortUnsaved.restore();revLock.refreshOnConflict(snap,error);setFailure(error instanceof Error?error.message:'短料未结案');}}).finally(()=>{if(live.current&&currentScope.current===bound){lock.current=false;setBusy(false);}});}}>{uiText('确认结案')}</Button></>}>
        {failure&&<Banner tone="bad" title={uiText('短料未结案')}>{failure}</Banner>}<Facts cols={2} items={[{label:'原分配',value:`${activeAllocation?.metres || 0} ${uiUnit('米')}`},{label:'已接收',value:`${accepted} ${uiUnit('米')}`},{label:'不补发',value:`${Math.round((Number(activeAllocation?.metres || 0)-accepted)*10000)/10000} ${uiUnit('米')}`}]}/><fieldset className="mist-form-lock" disabled={blocked || !canShortClose}><Field label={uiText('不补发依据')} required><TextArea aria-label={uiText('不补发依据')} disabled={blocked || !canShortClose} value={shortReason} onChange={event=>setShortReason(event.target.value)} /></Field></fieldset>
      </Dialog>
      {shortUnsaved.dialog}
      {editUnsaved.dialog}
    </>}
    <MaterialDeliveryPanel rows={deliveries} />
  </section>;
}
