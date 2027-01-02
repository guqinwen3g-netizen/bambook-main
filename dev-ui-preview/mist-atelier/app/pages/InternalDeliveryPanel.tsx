import React from 'react';
import { BackLink, Banner, Button, Card, CardBody, CardHeader, DataTable, Drawer, EmptyState, Facts, MistPage, Mono, PageHeader, Pill, type Column } from '../../../../components/mist';
import type { MistOrder } from '../../../../server/src/shared/mistWorkspace';
import { internalDeliveryRevision, internalDeliverySources, internalDeliveryTotals, type InternalDelivery } from '../../../../server/src/shared/mistInternalDelivery';
import { uiText } from '../../../../services/interfaceLanguage';
import { mistApiRequest, useMistWorkspace } from '../runtime/workspace';
import { useOptionalMistSession } from '../runtime/auth';
import { workspaceMembers, memberSelectOptions } from '../runtime/members';
import { businessToday } from '../runtime/businessClock';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { useNav } from '../nav';
import { orderLocked } from './OrderTermination';
import { ModuleEditorDialog, ModuleEditorPage, type ModuleEditorSpec } from './modules/ModuleWorkbench';
import { field, text } from './modules/fulfillmentKit';
import { RecordDisclosure, shortWhen } from './modules/pageKit';
import { isOrderWritableInScope } from './modules/PricingPage';
import { collectHiddenTextTokens, maskSupplierLocation, maskSupplierLocationsInText, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { useRevisionLock, validRevision, type RevisionLockSnapshot } from './modules/useRevisionLock';

function statusOf(row: InternalDelivery) {
  const total = internalDeliveryTotals(row);
  if (row.cancelled) return { label: '已撤回', tone: 'neutral' as const };
  if (total.pending > 0) return { label: total.accepted || total.rejected ? '部分点收' : '待点收', tone: 'warn' as const };
  if (total.rejected > total.returned) return { label: '有拒收', tone: 'warn' as const };
  if (total.returned > 0) return { label: total.accepted ? '部分接收' : '已退回', tone: 'neutral' as const };
  return { label: '已接收', tone: 'ok' as const };
}
const quantity = (value: number, unit: string) => `${value} ${uiText(unit)}`;
const parseQtyMinor = (raw: unknown): bigint | null => {
  const s = String(raw ?? '').trim();
  if (!/^\d+(?:\.\d{1,4})?$/.test(s)) return null;
  const [intPart, fracPart = ''] = s.split('.');
  return BigInt(intPart) * 10000n + BigInt(fracPart.padEnd(4, '0'));
};
const numberToQtyMinor = (value: number): bigint => BigInt(Math.round(value * 10000));
type InternalDeliveryEditorSpec = ModuleEditorSpec & { requiredRole?: 'receiver' | 'sender' };

/** A handover references physical evidence; the recipient's commercial source can remain hidden. */
function InternalDeliveryRecords({ rows, selectedId, onSelect, onClose }: { rows: InternalDelivery[]; selectedId?: string; onSelect: (id: string) => void; onClose: () => void }) {
  const workspace = useMistWorkspace(), session = useOptionalMistSession(), { go } = useNav();
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(workspace.state, { canReadCustomers, canReadSuppliers }),
    [workspace.state, canReadCustomers, canReadSuppliers],
  );
  const maskText = React.useCallback((raw?: string | null) => {
    if (!raw) return '';
    return hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : raw;
  }, [hiddenNames]);
  const [editor, setEditor] = React.useState<InternalDeliveryEditorSpec | null>(null);
  const scope = `${workspace.workspace?.id || ''}:${session?.sessionKey || ''}:${session?.user?.id || ''}:${selectedId || ''}`;
  const revLock = useRevisionLock(scope, validRevision(workspace.workspace?.revision), () => setEditor(null), workspace.getLiveRevision);
  const workspaceRunRef = React.useRef(workspace.run);
  workspaceRunRef.current = workspace.run;
  const stateRef = React.useRef(workspace.state);
  stateRef.current = workspace.state;
  const runLocked = async (command: Parameters<typeof workspace.run>[0], snap: RevisionLockSnapshot) => {
    if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('页面状态已切换，请重新打开后操作');
    const hasRev = snap.expectedRevision !== undefined;
    try {
      const receipt = hasRev
        ? await workspaceRunRef.current(command, { expectedRevision: snap.expectedRevision })
        : await workspaceRunRef.current(command);
      if (hasRev || validRevision(workspace.workspace?.revision) !== undefined) {
        revLock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
      }
      return receipt;
    } catch (err) {
      revLock.refreshOnConflict(snap, err);
      throw err;
    }
  };
  React.useEffect(() => { setEditor(null); }, [scope]);
  const row = rows.find(item => item.id === selectedId), total = row ? internalDeliveryTotals(row) : undefined;
  const sourceOrder = workspace.state?.orders.find(order => order.id === row?.orderId);
  const sourceOrderWritable = !sourceOrder || isOrderWritableInScope(sourceOrder, workspace.state, workspace.workspace?.access, session?.user?.id || '');
  const receiver = !!row && row.receiverId === session?.user?.id && !!session?.hasPermission('orders:read') && !!session?.hasPermission('orders:write');
  const sender = !!sourceOrder && sourceOrderWritable && !!session?.hasPermission('orders:write') && sourceOrder.governance?.status === 'approved' && !orderLocked(sourceOrder) && sourceOrder.governance.changeDraft?.status !== 'pending';
  const receiverRef = React.useRef(receiver);
  const senderRef = React.useRef(sender);
  receiverRef.current = receiver;
  senderRef.current = sender;
  React.useEffect(() => {
    if (!editor || workspace.saving) return;
    if (editor.requiredRole === 'receiver' && !receiver) setEditor(null);
    else if (editor.requiredRole === 'sender' && !sender) setEditor(null);
  }, [editor, receiver, sender, workspace.saving]);
  const locked = workspace.loading || workspace.saving || !!workspace.pending || !!workspace.pendingCreate;
  const open = (build: (snap: RevisionLockSnapshot) => InternalDeliveryEditorSpec) => setEditor(build(revLock.capture()));
  const columns: Column<InternalDelivery>[] = [
    { key: 'source', header: '订单 / 款式', width: 'minmax(180px,2fr)', render: item => <><Mono>{item.orderCode}</Mono><span className="mist-cell-sub">{maskText(item.style)} · {maskText(item.lineName)}</span></> },
    { key: 'quantity', header: '交付数量', align: 'right', width: '110px', render: item => quantity(item.quantity, item.unit) },
    { key: 'received', header: '已接收', align: 'right', width: '110px', render: item => quantity(internalDeliveryTotals(item).accepted, item.unit) },
    { key: 'pending', header: '待接收', align: 'right', width: '110px', render: item => quantity(internalDeliveryTotals(item).pending, item.unit) },
    { key: 'receiver', header: '接收人', width: '100px', hideOnMobile: true, preserveCell: true, render: item => item.receiver },
    { key: 'state', header: '状态', width: '100px', render: item => { const status = statusOf(item); return <Pill tone={status.tone}>{uiText(status.label)}</Pill>; } },
  ];
  const revision = row ? internalDeliveryRevision(row) : 0;
  return <>
    <DataTable ariaLabel={uiText('内部交付记录')} columns={columns} rows={rows.slice().reverse()} rowKey={item => item.id} selectedKey={selectedId} onRowClick={item => onSelect(item.id)} loading={workspace.loading} empty={<EmptyState compact title={uiText('暂无内部交付记录')} />} />
    <Drawer open={!!row} title={uiText('内部交付')} sub={row?.orderCode} size="lg" onClose={() => { setEditor(null); onClose(); }}>
      {row && total && <div className="mist-col" data-internal-delivery={row.id}>
        <Facts cols={2} items={[{ label: '品名', value: maskText(row.lineName) }, { label: '款号', value: <Mono>{maskText(row.style)}</Mono> }, { label: '生产单', value: <Mono>{row.productionCode}</Mono> }, { label: '交付来源', value: uiText(row.source.kind === 'receipt' ? '工厂直接回交' : '成品出库') }, { label: '约定接收方', value: row.intendedReceiver }, { label: '本次接收账号', value: row.receiver }, { label: '交付地点', value: maskSupplierLocation(row.location, workspace.state, canReadSuppliers, { isFactorySite: row.source.kind === 'receipt' }) }, { label: '实际交付日期', value: row.date }, { label: '交付数量', value: quantity(row.quantity, row.unit) }, { label: '已接收', value: quantity(total.accepted, row.unit) }, { label: '待接收', value: quantity(total.pending, row.unit) }, { label: '已拒收', value: quantity(total.rejected, row.unit) }, { label: '拒收已退回', value: quantity(total.returned, row.unit) }]} />
        <RecordDisclosure title="交接依据"><p>{maskText(row.created.evidence)}</p><span className="mist-muted">{row.created.actor} · {shortWhen(row.created.at)}</span></RecordDisclosure>
        {!row.cancelled && <div className="mist-row mist-module-actions">
          {receiver && total.pending > 0 && <Button disabled={locked} onClick={() => open(snap => ({ requiredRole: 'receiver', title: '登记内部点收', submitLabel: '保存点收', initialValues: { accepted: total.pending, rejected: 0, evidence: '' }, fields: [field('accepted', '接收数量', 'number'), field('rejected', '拒收数量', 'number'), field('evidence', '点收依据', 'textarea')], submit: values => {
            if (!receiverRef.current) throw new Error('没有点收内部交付的权限');
            const liveRow = stateRef.current?.internalDeliveries?.find(item => item.id === row.id) ?? row;
            if (liveRow.cancelled) throw new Error('内部交付状态已变化，请重新打开核对');
            const liveTotal = internalDeliveryTotals(liveRow);
            const acceptedMinor = parseQtyMinor(values.accepted), rejectedMinor = parseQtyMinor(values.rejected);
            if (acceptedMinor === null || rejectedMinor === null) throw new Error('数量须为非负数，最多四位小数');
            const totalMinor = acceptedMinor + rejectedMinor;
            if (totalMinor <= 0n || totalMinor > numberToQtyMinor(liveTotal.pending)) throw new Error('本次点收须大于零且不超过待接收数量');
            const accepted = Number(acceptedMinor) / 10000, rejected = Number(rejectedMinor) / 10000;
            return runLocked({ type: 'order.internal.receive', payload: { id: row.id, accepted, rejected, expectedRevision: revision, evidence: text(values, 'evidence') } }, snap);
          } }))}>{uiText('登记点收')}</Button>}
          {receiver && row.checks.some(check => !check.reversed) && <Button disabled={locked} onClick={() => open(snap => ({ requiredRole: 'receiver', title: '更正内部点收', submitLabel: '确认更正', initialValues: { checkId: '', reason: '' }, fields: [{ ...field('checkId', '原点收记录', 'select', true, row.checks.filter(check => !check.reversed).map(check => ({ value: check.id, label: `${row.checks.indexOf(check)+1}. ${shortWhen(check.at)} · ${check.actor} · ${uiText('接收')} ${check.accepted} / ${uiText('拒收')} ${check.rejected}` }))), optionsOf: () => { const cur = stateRef.current?.internalDeliveries?.find(item => item.id === row.id) ?? row; return cur.checks.filter(check => !check.reversed).map(check => ({ value: check.id, label: `${cur.checks.indexOf(check)+1}. ${shortWhen(check.at)} · ${check.actor} · ${uiText('接收')} ${check.accepted} / ${uiText('拒收')} ${check.rejected}` })); } }, field('reason', '更正原因', 'textarea')], submit: values => {
            if (!receiverRef.current) throw new Error('没有更正内部点收的权限');
            const liveRow = stateRef.current?.internalDeliveries?.find(item => item.id === row.id) ?? row;
            const checkId = text(values, 'checkId');
            if (liveRow.cancelled || !liveRow.checks.some(check => check.id === checkId && !check.reversed)) throw new Error('所选点收记录不可用，请重新选择');
            return runLocked({ type: 'order.internal.reverseCheck', payload: { id: row.id, checkId, expectedRevision: revision, reason: text(values, 'reason') } }, snap);
          } }))}>{uiText('更正点收')}</Button>}
          {sender && total.rejected > total.returned && <Button disabled={locked} onClick={() => open(snap => ({ requiredRole: 'sender', title: '登记拒收退回', submitLabel: '保存退回', initialValues: { quantity: total.rejected - total.returned, date: businessToday(), evidence: '' }, fields: [field('quantity', '实际退回数量', 'number'), { ...field('date', '实际退回日期', 'date'), validate: val => !isCalendarDay(String(val ?? '').trim()) ? '请填写有效的实际退回日期' : undefined }, field('evidence', '实际退回依据', 'textarea')], submit: values => {
            if (!senderRef.current) throw new Error('没有登记拒收退回的权限');
            const liveRow = stateRef.current?.internalDeliveries?.find(item => item.id === row.id) ?? row;
            if (liveRow.cancelled) throw new Error('内部交付状态已变化，请重新打开核对');
            const liveTotal = internalDeliveryTotals(liveRow);
            const dateVal = text(values, 'date');
            if (!isCalendarDay(dateVal)) throw new Error('请填写有效的实际退回日期');
            const qtyMinor = parseQtyMinor(values.quantity);
            if (qtyMinor === null || qtyMinor <= 0n || qtyMinor > numberToQtyMinor(liveTotal.rejected) - numberToQtyMinor(liveTotal.returned)) throw new Error('实际退回数量须大于零且不超过待退回拒收数量');
            return runLocked({ type: 'order.internal.returnRejected', payload: { id: row.id, quantity: Number(qtyMinor) / 10000, date: dateVal, evidence: text(values, 'evidence'), expectedRevision: revision } }, snap);
          } }))}>{uiText('登记拒收退回')}</Button>}
          {sender && total.accepted === 0 && row.returns.length === 0 && <Button disabled={locked} variant="quiet" onClick={() => open(snap => ({ requiredRole: 'sender', title: '撤回内部交付', submitLabel: '确认撤回', submitVariant: 'danger', initialValues: { reason: '' }, fields: [field('reason', '撤回原因与实物去向', 'textarea')], submit: values => {
            if (!senderRef.current) throw new Error('没有撤回内部交付的权限');
            const liveRow = stateRef.current?.internalDeliveries?.find(item => item.id === row.id) ?? row;
            const liveTotal = internalDeliveryTotals(liveRow);
            if (liveRow.cancelled || liveTotal.accepted > 0 || liveRow.returns.length > 0) throw new Error('内部交付状态已变化，不能撤回');
            return runLocked({ type: 'order.internal.cancel', payload: { id: row.id, expectedRevision: revision, reason: text(values, 'reason') } }, snap);
          } }))}>{uiText('撤回交付')}</Button>}
        </div>}
        <RecordDisclosure title="点收与更正记录">
          {!row.checks.length && <span className="mist-muted">{uiText('尚未点收')}</span>}
          {row.checks.map(check => <div className="mist-col" key={check.id}><div>{check.actor} · {shortWhen(check.at)}{check.reversed && <Pill tone="neutral">{uiText('已更正')}</Pill>}</div><Facts cols={2} items={[{ label: '接收数量', value: quantity(check.accepted, row.unit) }, { label: '拒收数量', value: quantity(check.rejected, row.unit) }]} /><p>{maskText(check.evidence)}</p>{check.reversed && <p>{check.reversed.actor} · {shortWhen(check.reversed.at)} · {maskText(check.reversed.evidence)}</p>}</div>)}
          {row.returns.map(item => <div className="mist-col" key={item.id}><div>{uiText('拒收退回')} · {quantity(item.quantity, row.unit)} · {item.date}</div><p>{maskText(item.evidence)}</p><span className="mist-muted">{item.actor} · {shortWhen(item.at)}</span></div>)}
          {row.cancelled && <p>{uiText('已撤回')} · {row.cancelled.actor} · {shortWhen(row.cancelled.at)} · {maskText(row.cancelled.evidence)}</p>}
        </RecordDisclosure>
        {sourceOrder && <Button onClick={() => go('orders/detail', sourceOrder.id, { section: sourceOrder.type })}>{uiText('打开来源订单')}</Button>}
      </div>}
    </Drawer>
    <ModuleEditorDialog spec={editor} onClose={() => setEditor(null)} />
  </>;
}

export function InternalDeliveryPanel({ order }: { order: MistOrder }) {
  const workspace = useMistWorkspace(), session = useOptionalMistSession(), { go } = useNav();
  const [selected, setSelected] = React.useState<string>();
  if (!workspace.state || order.governance?.contract.kind !== 'internal' || order.governance.contract.internalSupply) return null;
  const rows = (workspace.state.internalDeliveries || []).filter(row => row.orderId === order.id);
  const orderInScope = isOrderWritableInScope(order, workspace.state, workspace.workspace?.access, session?.user?.id || '');
  const writable = orderInScope && !!session?.hasPermission('orders:write') && ['orders:read', 'production:read', 'procurement:read'].every(permission => session?.hasPermission(permission));
  const ready = order.governance.status === 'approved' && !orderLocked(order) && order.governance.changeDraft?.status !== 'pending';
  const deliverable = internalDeliverySources(workspace.state, order.id).some(source => source.source.kind !== 'stockIssue' || session?.hasPermission('inventory:read'));
  return <Card data-internal-delivery-panel>
    <CardHeader title={uiText('内部交付')} tools={writable && ready && deliverable ? <Button disabled={workspace.saving || !!workspace.pending || !!workspace.pendingCreate} onClick={() => go('orders/detail', order.id, { section: 'internal-delivery-new' })}>{uiText('登记内部交付')}</Button> : undefined} />
    <InternalDeliveryRecords rows={rows} selectedId={selected} onSelect={setSelected} onClose={() => setSelected(undefined)} />
  </Card>;
}

export function InternalDeliveryInbox() {
  const workspace = useMistWorkspace(), session = useOptionalMistSession(), { route, go } = useNav();
  const rows = (workspace.state?.internalDeliveries || []).filter(row => row.receiverId === session?.user?.id);
  return <MistPage>
    <BackLink onClick={() => go('orders')}>{uiText('订单管理')}</BackLink>
    <PageHeader title={uiText('内部接收')} />
    {route.id && !workspace.loading && !rows.some(row => row.id === route.id) && <Banner variant="notice" tone="warn" title={uiText('未找到指定的内部交付')} />}
    <Card><InternalDeliveryRecords key={`${workspace.workspace?.id}:${session?.sessionKey}`} rows={rows} selectedId={route.id} onSelect={id => go('orders', id, { section: 'internal-deliveries' })} onClose={() => go('orders', undefined, { section: 'internal-deliveries' })} /></Card>
  </MistPage>;
}

// The receiver list comes from the server with the same rule as the final send check
// (active member with order read and write), so an ineligible account is never offered.
export function InternalDeliveryCreate({ order, onClose }: { order: MistOrder; onClose: () => void }) {
  const workspace = useMistWorkspace(), session = useOptionalMistSession(), workspaceId = workspace.workspace?.id;
  const scopeKey = `${workspaceId ?? ''}:${session?.sessionKey ?? ''}:${session?.user?.id ?? ''}`;
  const [receivers, setReceivers] = React.useState<Array<{ id: string; name: string }> | null>(null), [failed, setFailed] = React.useState(''), [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    setReceivers(null);
    setFailed('');
    if (!workspaceId) return;
    let alive = true;
    const controller = new AbortController();
    mistApiRequest('/api/mist/workspaces/' + encodeURIComponent(workspaceId) + '/internal-receivers', { signal: controller.signal })
      .then((r: { receivers: Array<{ id: string; name: string }> }) => { if (alive && !controller.signal.aborted) setReceivers(r.receivers); })
      .catch((e: unknown) => {
        if (!alive || controller.signal.aborted || (e as { name?: unknown })?.name === 'AbortError') return;
        setFailed(e instanceof Error ? e.message : '接收账号读取失败');
      });
    return () => { alive = false; controller.abort(); };
  }, [workspaceId, scopeKey, attempt]);
  if (failed) return <MistPage><BackLink onClick={onClose}>{uiText('返回订单')}</BackLink><Card><CardBody><EmptyState title={uiText('接收账号读取失败')} description={failed} action={<Button onClick={() => setAttempt(n => n + 1)}>{uiText('重新读取')}</Button>} /></CardBody></Card></MistPage>;
  if (!receivers) return <MistPage><BackLink onClick={onClose}>{uiText('返回订单')}</BackLink><Card><CardBody><EmptyState title={uiText('正在读取接收账号')} /></CardBody></Card></MistPage>;
  return <InternalDeliveryForm key={scopeKey} order={order} onClose={onClose} receivers={receivers} />;
}
function InternalDeliveryForm({ order, onClose, receivers }: { order: MistOrder; onClose: () => void; receivers: Array<{ id: string; name: string }> }) {
  const workspace = useMistWorkspace(), session = useOptionalMistSession();
  const formScopeKey = `${workspace.workspace?.id ?? ''}:${session?.sessionKey ?? ''}:${session?.user?.id ?? ''}:${order.id}`;
  const revLock = useRevisionLock(formScopeKey, validRevision(workspace.workspace?.revision), undefined, workspace.getLiveRevision);
  const snapRef = React.useRef<RevisionLockSnapshot | null>(null);
  const submittedRef = React.useRef(false);
  if (!snapRef.current) snapRef.current = revLock.capture();
  React.useLayoutEffect(() => {
    if (submittedRef.current) return;
    if (snapRef.current?.expectedRevision === undefined && validRevision(workspace.getLiveRevision?.() ?? workspace.workspace?.revision) !== undefined) {
      snapRef.current = revLock.capture();
    }
  }, [workspace.workspace?.revision, formScopeKey]);
  const [expectedRevision] = React.useState(() => (workspace.state?.internalDeliveries || []).filter(row => row.orderId === order.id).length);
  const members = workspaceMembers(workspace.workspace, workspace.state, session?.user);
  const eligible = members.filter(member => receivers.some(r => r.id === member.id));
  // Keep the opening evidence and revision stable while awaiting the acknowledgement.
  // The service rechecks current quantities and membership; a stale form never silently adopts a new source.
  const [sources] = React.useState(() => workspace.state ? internalDeliverySources(workspace.state, order.id).filter(source => source.source.kind !== 'stockIssue' || session?.hasPermission('inventory:read')) : []);
  const orderInScope = isOrderWritableInScope(order, workspace.state, workspace.workspace?.access, session?.user?.id || '');
  const allowed = orderInScope && order.governance?.contract.kind === 'internal' && !order.governance.contract.internalSupply && order.governance.status === 'approved' && !orderLocked(order) && order.governance.changeDraft?.status !== 'pending' && ['orders:write', 'orders:read', 'production:read', 'procurement:read'].every(permission => session?.hasPermission(permission));
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const allowedRef = React.useRef(allowed);
  const runRef = React.useRef(workspace.run);
  const wsRevRef = React.useRef(validRevision(workspace.workspace?.revision));
  const stateRef = React.useRef(workspace.state);
  const canReadCustomersRef = React.useRef(canReadCustomers);
  const canReadSuppliersRef = React.useRef(canReadSuppliers);
  const eligibleRef = React.useRef(eligible);
  const mountedEditorRef = React.useRef(false);
  if (allowed && sources.length > 0) mountedEditorRef.current = true;
  allowedRef.current = allowed;
  runRef.current = workspace.run;
  wsRevRef.current = validRevision(workspace.workspace?.revision);
  stateRef.current = workspace.state;
  canReadCustomersRef.current = canReadCustomers;
  canReadSuppliersRef.current = canReadSuppliers;
  eligibleRef.current = eligible;
  const [spec] = React.useState<ModuleEditorSpec>(() => {
    const maskSourceText = (raw?: string | null) => {
      if (!raw) return '';
      const curState = stateRef.current;
      const curCanCust = canReadCustomersRef.current;
      const curCanSup = canReadSuppliersRef.current;
      const tokens = collectHiddenTextTokens(curState, { canReadCustomers: curCanCust, canReadSuppliers: curCanSup });
      return tokens.length ? replaceHiddenCounterpartyNames(raw, tokens) : raw;
    };
    const displaySourceLocation = (item: (typeof sources)[number]) =>
      maskSupplierLocation(item.location, stateRef.current, canReadSuppliersRef.current, { isFactorySite: item.source.kind === 'receipt' });
    const prefillLocation = (item: (typeof sources)[number] | undefined) => {
      if (!item) return '';
      const rawLoc = item.location || '';
      const masked = displaySourceLocation(item);
      if (
        !canReadSuppliersRef.current
        && Boolean(rawLoc.trim())
        && (masked === uiText('已隐藏') || maskSupplierLocationsInText(rawLoc, stateRef.current, false) !== rawLoc)
      ) {
        return '';
      }
      return masked;
    };
    const buildSourceOptions = () => sources.map(source => ({
      value: source.key,
      label: `${maskSourceText(source.style)} · ${source.productionCode} · ${uiText(source.source.kind === 'receipt' ? '工厂直接回交' : '成品出库')} · ${source.date} · ${displaySourceLocation(source)} · ${uiText('可交')} ${quantity(source.remaining, source.unit)}`,
      preserveLabel: true,
    }));
    return {
    title: '登记内部交付', submitLabel: '确认交付', initialValues: { source: sources.length === 1 ? sources[0].key : '', quantity: sources.length === 1 ? sources[0].remaining : '', receiverId: eligible.length === 1 ? eligible[0].id : '', location: sources.length === 1 ? prefillLocation(sources[0]) : '', date: businessToday(), evidence: '' },
    derive: (key, value) => { const picked = key === 'source' ? sources.find(item => item.key === value) : undefined; return picked ? { quantity: picked.remaining, location: prefillLocation(picked) } : {}; },
    sections: [{ id: 'handover', label: '实物与接收', fields: ['source', 'quantity', 'receiverId'] }, { id: 'evidence', label: '交付依据', fields: ['location', 'date', 'evidence'] }],
    fields: [
      { ...field('source', '交付来源', 'select', true, buildSourceOptions()), optionsOf: buildSourceOptions },
      field('quantity', '本次交付数量', 'number'),
      { ...field('receiverId', '本次接收账号', 'select', true, memberSelectOptions(eligible)), optionsOf: () => memberSelectOptions(eligibleRef.current) },
      field('location', '交付地点'),
      { ...field('date', '实际交付日期', 'date'), validate: val => !isCalendarDay(String(val ?? '').trim()) ? '请填写有效的实际交付日期' : undefined },
      field('evidence', '交接依据', 'textarea'),
    ],
    submit: async values => {
      if (!allowedRef.current) throw new Error('当前不能登记内部交付');
      const snap = snapRef.current ?? revLock.capture();
      if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('页面状态已切换，请重新打开后操作');
      const source = sources.find(item => item.key === values.source);
      if (!source) throw new Error('交付来源已变化，请重新核对');
      const receiverId = text(values, 'receiverId');
      if (!eligibleRef.current.some(m => m.id === receiverId)) throw new Error('所选接收账号不可用，请重新选择');
      const dateVal = text(values, 'date');
      if (!isCalendarDay(dateVal)) throw new Error('请填写有效的实际交付日期');
      const amountMinor = parseQtyMinor(values.quantity);
      if (amountMinor === null || amountMinor <= 0n || amountMinor > numberToQtyMinor(source.remaining)) throw new Error('交付数量须大于零且不超过来源可交数量');
      const cmd = { type: 'order.internal.send' as const, payload: { orderId: order.id, productionId: source.productionId, source: source.source, quantity: Number(amountMinor) / 10000, receiverId, location: text(values, 'location'), date: dateVal, evidence: text(values, 'evidence'), expectedRevision } };
      submittedRef.current = true;
      const hasRev = snap.expectedRevision !== undefined;
      try {
        const receipt = hasRev
          ? await runRef.current(cmd, { expectedRevision: snap.expectedRevision })
          : await runRef.current(cmd);
        if (hasRev || wsRevRef.current !== undefined) {
          revLock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
        }
        return receipt;
      } catch (err) {
        revLock.refreshOnConflict(snap, err);
        throw err;
      }
    },
  }; });
  const keepForInFlight = mountedEditorRef.current && (workspace.saving || Boolean(workspace.pending) || Boolean(workspace.pendingCreate));
  if ((!allowed || !sources.length) && !keepForInFlight) return <MistPage><BackLink onClick={onClose}>{uiText('返回订单')}</BackLink><Card><CardBody><EmptyState title={uiText(!allowed ? '当前不能登记内部交付' : '暂无可交付的成品')} description={uiText(!allowed ? '请核对订单状态与来源读取权限' : '需有最终完工、有效 QC 及实际回交或成品出库')} /></CardBody></Card></MistPage>;
  return <ModuleEditorPage spec={spec} onClose={onClose} />;
}
