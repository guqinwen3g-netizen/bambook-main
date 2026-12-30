import { interfaceLocale, uiText, ui } from '../../../../../services/interfaceLanguage';
/** Explicit approval lists override the existing organization route; an empty list is not a submission blocker. */
import React from 'react';
import { Pencil, RefreshCw } from 'lucide-react';
import { Banner, Button, Card, Checkbox, DataTable, Drawer, Field, Pill, TextArea, Toolbar, useToast, type Column } from '../../../../../components/mist';
import { useMistSession } from '../../runtime/auth';
import { organizationApi, type ApprovalBusinessLine, type ApprovalCandidate, type SupplierAuthorityKind } from '../../runtime/organization';
import { FailureNotice } from '../../runtime/FailureNotice';
import { useUnsavedGuard } from './useUnsavedGuard';
import { stableJson } from '../../../../../server/src/shared/stableJson';

const LINES: Array<{ value: ApprovalBusinessLine; label: string }> = [{ value: 'fabric', label: '面料' }, { value: 'garment', label: '成衣' }];
const KINDS: Array<{ value: SupplierAuthorityKind; label: string }> = [{ value: 'purchase', label: '采购合同' }, { value: 'processing', label: '加工合同' }];
const message = (e: unknown, fallback: string) => e instanceof Error ? e.message : fallback;
type NoticeText = { text: string; dynamic: boolean };
const errorNotice = (e: unknown, fallback: string): NoticeText =>
  e instanceof Error && e.message
    ? { text: e.message, dynamic: true }
    : { text: fallback, dynamic: false };
const staticNotice = (text: string): NoticeText => ({ text, dynamic: false });
const renderNotice = (notice: NoticeText) => <span>{notice.dynamic ? notice.text : uiText(notice.text)}</span>;
/** 一行 = 一项审批资格：订单（按业务域）或供应商承诺（按合同类型 × 业务域）。version 只对供应商承诺有意义。 */
type Row = { id: string; label: string; scope: string; area: 'order' | 'supplier'; line: ApprovalBusinessLine; kind?: SupplierAuthorityKind; userIds: string[]; version?: number; unavailable?: string; unavailableDynamic?: boolean };
type Loaded = { users: ApprovalCandidate[]; rows: Row[] };

export function AdminApprovalAuthorities() {
  const session = useMistSession(), toast = useToast();
  const [data, setData] = React.useState<Loaded | null>(null), [loading, setLoading] = React.useState(true), [error, setError] = React.useState('');
  const [editing, setEditing] = React.useState<Row | null>(null), [picked, setPicked] = React.useState<string[]>([]), [reason, setReason] = React.useState(''), [formError, setFormError] = React.useState<NoticeText | null>(null), [busy, setBusy] = React.useState(false);
  const [initialSnapshot, setInitialSnapshot] = React.useState<string | null>(null);
  const serial = React.useRef(0);
  const submitSeq = React.useRef(0);
  const submitLock = React.useRef(false);
  const aliveRef = React.useRef(true);
  const activeSessionRef = React.useRef(session.sessionKey);
  activeSessionRef.current = session.sessionKey;
  const requestKeyRef = React.useRef<string | null>(null);
  const requestSnapshotRef = React.useRef<string | null>(null);
  const loadAbortRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      loadAbortRef.current?.abort();
      loadAbortRef.current = null;
      serial.current += 1;
      submitSeq.current += 1;
      submitLock.current = false;
    };
  }, []);
  const currentSnapshot = React.useMemo(() => stableJson({ picked: [...picked].sort(), reason }), [picked, reason]);
  const unsaved = useUnsavedGuard({ dirty: !!editing && initialSnapshot !== null && currentSnapshot !== initialSnapshot });
  const orderWriter = session.hasPermission('users:admin');
  const supplierWriter = session.hasRole('owner', 'admin') && session.hasPermission('dictionary:write');
  const load = React.useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const boundSession = session.sessionKey;
    const run = ++serial.current;
    const isCurrent = () => aliveRef.current && run === serial.current && activeSessionRef.current === boundSession && !controller.signal.aborted;
    setLoading(true); setError('');
    try {
      const config = await organizationApi.orderApprovalAuthorities(controller.signal);
      if (!isCurrent()) return;
      const rows: Row[] = LINES.map(line => ({ id: 'order:' + line.value, label: line.label + '订单', scope: '订单主审批 · 须持有订单写入权限', area: 'order', line: line.value, userIds: config.assignments.filter(a => a.businessLine === line.value).map(a => a.userId) }));
      for (const kind of KINDS) for (const line of LINES) {
        const base = { id: 'supplier:' + kind.value + ':' + line.value, label: line.label + kind.label, scope: '供应商承诺审批 · 须持有采购审批权限', area: 'supplier' as const, line: line.value, kind: kind.value };
        if (!supplierWriter) { rows.push({ ...base, userIds: [], unavailable: '仅老板或持数据字典写入权限的管理员可查看和调整' }); continue; }
        try {
          const { item } = await organizationApi.supplierApprovalAuthority(kind.value, line.value, controller.signal);
          if (!isCurrent()) return;
          rows.push({ ...base, userIds: item.userIds, version: item.version });
        } catch (e) {
          if (!isCurrent()) return;
          const detail = e instanceof Error && e.message ? e.message : '';
          rows.push({ ...base, userIds: [], unavailable: detail || '读取失败', unavailableDynamic: !!detail });
        }
      }
      if (isCurrent()) setData({ users: config.users, rows });
    } catch (e) { if (isCurrent()) setError(message(e, '审批资格读取失败')); }
    finally {
      if (loadAbortRef.current === controller) loadAbortRef.current = null;
      if (isCurrent()) setLoading(false);
    }
  }, [session.sessionKey, supplierWriter]);
  React.useEffect(() => {
    submitSeq.current += 1;
    submitLock.current = false;
    requestKeyRef.current = null;
    requestSnapshotRef.current = null;
    setData(null);
    setError('');
    setEditing(null);
    setPicked([]);
    setReason('');
    setFormError(null);
    setBusy(false);
    setInitialSnapshot(null);
  }, [session.sessionKey]);
  React.useEffect(() => { void load(); return () => { serial.current += 1; }; }, [session.sessionKey, load]);

  const name = (id: string) => data?.users.find(u => u.id === id)?.displayName ?? id;
  const canEdit = (row: Row) => !row.unavailable && (row.area === 'order' ? orderWriter : supplierWriter);
  const open = (row: Row) => {
    setEditing(row);
    setPicked(row.userIds);
    setReason('');
    setFormError(null);
    requestKeyRef.current = null;
    requestSnapshotRef.current = null;
    setInitialSnapshot(stableJson({ picked: [...row.userIds].sort(), reason: '' }));
  };
  const requestClose = () => {
    if (busy || submitLock.current) return;
    unsaved.guard(() => { setEditing(null); setInitialSnapshot(null); requestKeyRef.current = null; requestSnapshotRef.current = null; });
  };
  React.useEffect(() => {
    const denied = (editing?.area === 'order' && !orderWriter) || (editing?.area === 'supplier' && !supplierWriter);
    if (denied && !busy && !submitLock.current) {
      unsaved.release();
      setEditing(null);
      setInitialSnapshot(null);
      requestKeyRef.current = null;
      requestSnapshotRef.current = null;
    }
  }, [editing, orderWriter, supplierWriter, busy, unsaved.release]);
  const save = async () => {
    if (!editing || busy || submitLock.current) return;
    if (editing.area === 'order' && !orderWriter) return;
    if (editing.area === 'supplier' && !supplierWriter) return;
    if (editing.area === 'supplier' && !reason.trim()) { setFormError(staticNotice('请填写配置理由')); return; }
    const submittedEditing = editing;
    const boundSession = session.sessionKey;
    const seq = ++submitSeq.current;
    const isCurrent = () => aliveRef.current && seq === submitSeq.current && activeSessionRef.current === boundSession;
    submitLock.current = true;
    setBusy(true); setFormError(null);
    unsaved.release();
    try {
      if (submittedEditing.area === 'order') await organizationApi.setOrderApprovalAuthorities(submittedEditing.line, picked);
      else {
        const payloadSnap = stableJson({ kind: submittedEditing.kind, line: submittedEditing.line, userIds: [...picked].sort(), version: submittedEditing.version ?? 0, reason: reason.trim() });
        if (!requestKeyRef.current || requestSnapshotRef.current !== payloadSnap) {
          requestKeyRef.current = 'supplier-authority:' + crypto.randomUUID();
          requestSnapshotRef.current = payloadSnap;
        }
        await organizationApi.setSupplierApprovalAuthority(submittedEditing.kind!, submittedEditing.line, { requestKey: requestKeyRef.current, userIds: picked, expectedConfigVersion: submittedEditing.version ?? 0, reason: reason.trim() });
      }
      if (!isCurrent()) return;
      requestKeyRef.current = null;
      requestSnapshotRef.current = null;
      toast(uiText(submittedEditing.label) + uiText('审批人已保存'));
      setEditing(null); setInitialSnapshot(null); await load();
    } catch (e) {
      if (!isCurrent()) return;
      if (Number((e as { status?: unknown })?.status ?? 0) === 409 && submittedEditing.area === 'supplier' && submittedEditing.kind) {
        requestKeyRef.current = null;
        requestSnapshotRef.current = null;
        void organizationApi.supplierApprovalAuthority(submittedEditing.kind, submittedEditing.line).then(({ item }) => {
          if (!isCurrent()) return;
          setEditing(cur => (cur && cur.id === submittedEditing.id ? { ...cur, version: item.version } : cur));
          setData(prev => prev ? { ...prev, rows: prev.rows.map(r => (r.id === submittedEditing.id ? { ...r, userIds: item.userIds, version: item.version } : r)) } : prev);
        }).catch(() => undefined);
      }
      unsaved.restore();
      setFormError(errorNotice(e, '审批资格保存失败'));
    } finally {
      if (seq === submitSeq.current) {
        submitLock.current = false;
        if (aliveRef.current && activeSessionRef.current === boundSession) setBusy(false);
      }
    }
  };
  const columns: Column<Row>[] = [
    { key: 'label', header: '审批事项', width: 'minmax(180px,1.4fr)', render: row => <><b>{uiText(row.label)}</b><div className="mist-note">{uiText(row.scope)}</div></> },
    { key: 'users', header: '审批人', width: 'minmax(220px,2fr)', render: row => row.unavailable ? <span className="mist-note">{row.unavailableDynamic ? row.unavailable : uiText(row.unavailable)}</span> : row.userIds.length ? <span>{row.userIds.map(name).join(interfaceLocale() === 'en-US' ? ', ' : '、')}</span> : <span className="mist-note">{uiText("部门主管 / 上级")}</span> },
    { key: 'status', header: '状态', width: '96px', render: row => row.unavailable ? <Pill tone="neutral">{uiText("不可读取")}</Pill> : row.userIds.length ? <Pill tone="ok">{uiText("已配置")}</Pill> : <Pill tone="neutral">{uiText("按组织审批")}</Pill> },
    { key: 'action', header: '', width: '96px', align: 'right', render: row => <Button size="sm" icon={Pencil} disabled={!canEdit(row)} title={row.unavailable ? (row.unavailableDynamic ? row.unavailable : uiText(row.unavailable)) : !canEdit(row) ? uiText('无修改权限') : undefined} onClick={() => open(row)} aria-label={ui`调整${uiText(row.label)}审批人`}>{uiText("调整")}</Button> },
  ];
  return <>
    <Toolbar right={<Button icon={RefreshCw} loading={loading} onClick={() => void load()}>{uiText("重新读取")}</Button>} />
    {error && <FailureNotice title={"审批资格读取失败"} detail={error} />}
    {data && !supplierWriter && <Banner tone="neutral" title={uiText("供应商承诺审批人仅老板或管理员可修改")}>{uiText("当前账号可调整订单审批负责人；供应商承诺审批人须由持有数据字典写入权限的老板或管理员办理。")}</Banner>}
    <Card><DataTable ariaLabel={uiText("审批资格")} rows={data?.rows ?? []} rowKey={row => row.id} loading={loading && !data} columns={columns} /></Card>
    <Drawer open={!!editing} onClose={requestClose} title={editing ? ui`调整${uiText(editing.label)}审批人` : ''} sub={editing ? uiText(editing.scope) : undefined}
      footer={<div className="mist-row"><Button variant="primary" loading={busy} onClick={() => void save()}>{uiText("保存")}</Button><Button disabled={busy} onClick={requestClose}>{uiText("取消")}</Button></div>}>
      <div className="mist-col">
      {formError && <Banner tone="bad" title={uiText("未保存")}>{renderNotice(formError)}</Banner>}
      <div className="mist-col" role="group" aria-label={ui`${uiText(editing?.label ?? '')}审批人`}>{[...(data?.users ?? [])].sort((a, b) => Number(editing?.userIds.includes(b.id)) - Number(editing?.userIds.includes(a.id))).map(user =>
        <Checkbox key={user.id} label={<span>{user.displayName}</span>} checked={picked.includes(user.id)} disabled={busy}
          onChange={on => setPicked(on ? [...picked, user.id] : picked.filter(id => id !== user.id))} />)}</div>
      {editing?.area === 'supplier' && <Field label={uiText("配置理由")} required full><TextArea aria-label={uiText("配置理由")} maxLength={2000} value={reason} disabled={busy} onChange={e => setReason(e.target.value)} /></Field>}
      </div>
    </Drawer>
    {unsaved.dialog}
  </>;
}
