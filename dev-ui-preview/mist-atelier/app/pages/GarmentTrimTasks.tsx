import React from 'react';
import { Button, Card, CardHeader, Facts, Pill, TextLink } from '../../../../components/mist';
import { trimNoticeCurrent, trimTaskChangeBlocker, type GarmentTrimTask, type TrimNotice } from '../../../../server/src/shared/mistGarmentTrimTasks';
import type { MarketSupplier } from '../../../../server/src/shared/mistMarket';
import { relationHoldReason } from '../../../../server/src/shared/mistRelationHold';
import { isServiceSupplier, productionSupplierUnavailableReason, supplierBusinessDay } from '../../../../server/src/shared/mistSupplierStatus';
import type { MistDev } from '../../../../server/src/shared/mistWorkspace';
import { uiText } from '../../../../services/interfaceLanguage';
import { businessNow } from '../runtime/businessClock';
import { useOptionalMistSession } from '../runtime/auth';
import { FailureNotice } from '../runtime/FailureNotice';
import { FileName } from '../runtime/files';
import { useMistWorkspace } from '../runtime/workspace';
import { useNav } from '../nav';
import { developmentNoticeBundle } from './developmentNoticeBundle';
import { ModuleEditorDialog, moduleFileIds, type ModuleEditorSpec } from './modules/ModuleWorkbench';
import { useRouteScope } from './modules/useRouteDraft';
import type { MistCommand } from '../../../../server/src/shared/mistWorkspace';

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
type LockSnapshot = { scope: string; epoch: number; expectedRevision: number | undefined };
function useRevisionLock(scopeKey: string, renderedRevision: number | undefined, onScopeChange?: () => void) {
  const [, bump] = React.useState(0);
  const mountedRef = React.useRef(true);
  const activeScopeRef = React.useRef(scopeKey);
  const prevScopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const renderedRevisionRef = React.useRef<number | undefined>(validRevision(renderedRevision));
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const onScopeChangeRef = React.useRef(onScopeChange);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  React.useLayoutEffect(() => {
    onScopeChangeRef.current = onScopeChange;
  });
  React.useLayoutEffect(() => {
    const cleanRev = validRevision(renderedRevision);
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      activeScopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      renderedRevisionRef.current = cleanRev;
      onScopeChangeRef.current?.();
      return;
    }
    renderedRevisionRef.current = cleanRev;
    if (consumedRevisionRef.current !== undefined && cleanRev !== undefined && cleanRev > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
  }, [scopeKey, renderedRevision]);
  const isCurrent = React.useCallback(
    (boundScope: string, capturedEpoch: number) =>
      mountedRef.current && activeScopeRef.current === boundScope && scopeEpochRef.current === capturedEpoch,
    [],
  );
  const resolveRevision = React.useCallback((liveInput: number | undefined): number | undefined => {
    const live = validRevision(liveInput);
    const consumed = consumedRevisionRef.current;
    const activeConsumed = consumed !== undefined && live !== undefined && live > consumed ? undefined : consumed;
    const ack = ackRevisionRef.current;
    const candidate = live !== undefined && ack !== undefined ? Math.max(live, ack) : (ack ?? live);
    if (activeConsumed !== undefined && candidate !== undefined && candidate <= activeConsumed) return undefined;
    return candidate;
  }, []);
  const capture = React.useCallback((): LockSnapshot => ({
    scope: activeScopeRef.current,
    epoch: scopeEpochRef.current,
    expectedRevision: resolveRevision(renderedRevisionRef.current),
  }), [resolveRevision]);
  const recordReceipt = React.useCallback(
    (sentRevision: number | undefined, receipt: unknown, boundScope: string, capturedEpoch: number) => {
      if (!isCurrent(boundScope, capturedEpoch)) return;
      const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
      let changed = false;
      if (nextRev !== undefined) {
        const prevAck = ackRevisionRef.current;
        const effective = prevAck !== undefined && prevAck > nextRev ? prevAck : nextRev;
        if (ackRevisionRef.current !== effective) { ackRevisionRef.current = effective; changed = true; }
        if (consumedRevisionRef.current !== undefined && effective > consumedRevisionRef.current) { consumedRevisionRef.current = undefined; changed = true; }
      } else if (sentRevision !== undefined) {
        const nextConsumed = consumedRevisionRef.current !== undefined ? Math.max(consumedRevisionRef.current, sentRevision) : sentRevision;
        if (consumedRevisionRef.current !== nextConsumed) { consumedRevisionRef.current = nextConsumed; changed = true; }
        if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= nextConsumed) { ackRevisionRef.current = undefined; changed = true; }
      }
      if (changed) bump(n => n + 1);
    },
    [isCurrent],
  );
  return { capture, recordReceipt, isCurrent };
}

export function GarmentTrimTasks({ dev }: { dev: MistDev }) {
  const w = useMistWorkspace(), session = useOptionalMistSession(), { go } = useNav(), scope = useRouteScope();
  const [editor, setEditor] = React.useState<ModuleEditorSpec | null>(null);
  const [packaging, setPackaging] = React.useState(''), [generating, setGenerating] = React.useState(''), [failure, setFailure] = React.useState('');
  const lock = React.useRef<symbol | null>(null);
  const activeDevIdRef = React.useRef(dev.id);
  React.useLayoutEffect(() => {
    activeDevIdRef.current = dev.id;
  }, [dev.id]);
  const scopeKey = `${w.workspace?.id ?? ''}\0${session?.sessionKey || ''}\0${session?.user?.id || ''}`;
  const resetTransient = () => {
    lock.current = null;
    setEditor(null);
    setGenerating('');
    setPackaging('');
    setFailure('');
  };
  const revLock = useRevisionLock(scopeKey, w.workspace?.revision, resetTransient);
  const runWithLock = async (command: MistCommand, snap: LockSnapshot) => {
    if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('页面作用域已切换，请重新打开后操作');
    const receipt = snap.expectedRevision !== undefined
      ? await w.run(command, { expectedRevision: snap.expectedRevision })
      : await w.run(command);
    revLock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
    return receipt;
  };
  React.useEffect(() => {
    resetTransient();
  }, [dev.id]);
  const today = supplierBusinessDay(businessNow());
  const allSuppliers = w.state?.market?.suppliers ?? [];
  const supplierBlockReason = (row: MarketSupplier) =>
    productionSupplierUnavailableReason(row, today) || (w.state ? relationHoldReason(w.state, { supplierId: row.id }) : '');
  const suppliers = allSuppliers.filter(row => !supplierBlockReason(row));
  const tasks = dev.trimTasks ?? [], canWrite = session?.hasPermission('products:write') && !trimTaskChangeBlocker(dev);
  const canEditRequest = canWrite && session?.hasPermission('suppliers:read');
  const getFile = (id: string) => w.state?.files.find(file => file.id === id);
  const originals = (ids: string[]) => ids.map(id => {
    const file = getFile(id);
    return file ? <FileName key={id} file={file}/> : null;
  });
  const request = (task?: GarmentTrimTask) => {
    const snap = revLock.capture();
    const requestSuppliers = allSuppliers.filter(row =>
      !supplierBlockReason(row) || (!!task?.supplierId && row.id === task.supplierId && !isServiceSupplier(row)),
    );
    setEditor({
      title: task ? '修改辅料任务' : '安排辅料任务', submitLabel: '保存任务',
      fields: [
        { key: 'requirements', label: '开发要求', type: 'textarea', required: true },
        {
          key: 'supplierId', label: '供应商', type: 'select', required: true,
          options: requestSuppliers.map(row => {
            const reason = supplierBlockReason(row);
            return { value: row.id, label: reason ? `${row.name} · 原供应商（${uiText(reason)}）` : row.name };
          }),
        },
        { key: 'contact', label: '联系人' },
        { key: 'quantity', label: '数量', required: true },
        { key: 'unit', label: '单位', required: true },
        { key: 'dueDate', label: '交期', type: 'date', required: true },
        { key: 'fileIds', label: '任务附件', type: 'files' },
      ],
      initialValues: {
        requirements: task?.requirements ?? '', supplierId: task?.supplierId ?? '', contact: task?.contact ?? '',
        quantity: task?.quantity ?? '', unit: task?.unit ?? '', dueDate: task?.dueDate ?? '', fileIds: task?.fileIds.join(',') ?? '',
      },
      derive: (key, value) => {
        if (key !== 'supplierId') return {};
        const supplier = requestSuppliers.find(row => row.id === value);
        const contact = supplier?.contacts?.find(row => row.primary) ?? supplier?.contacts?.[0];
        return { contact: contact?.name ?? '' };
      },
      submit: values => runWithLock({
        type: 'development.trimTask.save', payload: {
          devId: dev.id, ...(task ? { taskId: task.id } : {}), requirements: String(values.requirements ?? ''),
          supplierId: String(values.supplierId ?? ''), contact: String(values.contact ?? ''), quantity: String(values.quantity ?? ''),
          unit: String(values.unit ?? ''), dueDate: String(values.dueDate ?? ''), fileIds: moduleFileIds(values.fileIds),
        },
      }, snap),
    });
  };
  const openConfirmation = (task: GarmentTrimTask) => {
    const snap = revLock.capture();
    setEditor({
      title: '确认辅料', submitLabel: '确认', description: task.code + ' · ' + task.supplierName,
      fields: [
        { key: 'name', label: '辅料名称', required: true }, { key: 'specification', label: '最终规格', type: 'textarea', required: true },
        { key: 'color', label: '颜色' }, { key: 'fileIds', label: '最终原件', type: 'files' },
      ],
      initialValues: { name: '', specification: '', color: '', fileIds: '' },
      submit: values => runWithLock({
        type: 'development.trimTask.confirm', payload: {
          devId: dev.id, taskId: task.id, name: String(values.name ?? ''), specification: String(values.specification ?? ''),
          color: String(values.color ?? ''), fileIds: moduleFileIds(values.fileIds),
        },
      }, snap),
    });
  };
  const catalog = (task: GarmentTrimTask) => {
    const snap = revLock.capture();
    setEditor({
      title: '转为辅料档案', submitLabel: '建立档案', fields: [{ key: 'sku', label: '公司产品编码', required: true }],
      initialValues: { sku: '' }, description: task.confirmed?.name,
      submit: values => runWithLock({
        type: 'development.trimTask.catalog', payload: { devId: dev.id, taskId: task.id, sku: String(values.sku ?? '') },
      }, snap),
    });
  };
  const generate = async (task: GarmentTrimTask) => {
    if (lock.current || w.saving || w.pending) return;
    const snap = revLock.capture();
    const devId = dev.id;
    const token = Symbol('trim-notice');
    lock.current = token;
    setGenerating(task.id);
    setFailure('');
    try {
      await runWithLock({ type: 'development.trimTask.notice', payload: { devId, taskId: task.id } }, snap);
    } catch (error) {
      if (revLock.isCurrent(snap.scope, snap.epoch) && activeDevIdRef.current === devId && scope.isCurrent()) {
        setFailure(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (lock.current === token) lock.current = null;
      if (revLock.isCurrent(snap.scope, snap.epoch) && activeDevIdRef.current === devId && scope.isCurrent()) {
        setGenerating(current => current === task.id ? '' : current);
      }
    }
  };
  const download = (notice: TrimNotice) => {
    const file = getFile(notice.fileId);
    if (!file) return;
    setFailure('');
    void w.downloadFile(file).catch(error => { if (scope.isCurrent()) setFailure(error instanceof Error ? error.message : String(error)); });
  };
  const bundle = async (notice: TrimNotice) => {
    if (lock.current || !w.state) return;
    const token = Symbol('trim-bundle');
    lock.current = token;
    setFailure('');
    setPackaging(notice.fileId);
    try {
      const result = await developmentNoticeBundle(notice, w.state.files, w.readFile, scope.isCurrent);
      if (!scope.isCurrent()) return;
      const url = URL.createObjectURL(new Blob([new Uint8Array(result.bytes).buffer], { type: 'application/zip' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = result.name;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (error) {
      if (scope.isCurrent()) setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      if (lock.current === token) lock.current = null;
      if (scope.isCurrent()) setPackaging(current => current === notice.fileId ? '' : current);
    }
  };
  if (!tasks.length && !canEditRequest) return null;
  return <Card aria-label={uiText('辅料任务')}>
    <CardHeader title={uiText('辅料任务')} tools={canEditRequest ?
      <Button size="sm" onClick={() => request()} disabled={!suppliers.length}>{uiText('安排辅料任务')}</Button> : undefined}/>
    {failure && <FailureNotice title="辅料操作未完成" detail={failure}/>}
    {tasks.map(task => {
      const current = !!w.state && trimNoticeCurrent(w.state, dev, task);
      const product = w.state?.market.products.find(row => row.id === task.catalogProductId);
      return <div key={task.id} className="mist-section" data-trim-task={task.id}>
        <div className="mist-row" style={{ flexWrap: 'wrap' }}>
          <strong>{task.code} · {task.supplierName}</strong>
          <Pill tone={task.confirmed ? 'ok' : 'neutral'}>{uiText(task.confirmed ? '已确认' : '待确认')}</Pill>
        </div>
        <Facts items={[
          { label: '开发要求', value: task.requirements }, { label: '数量', value: task.quantity + ' ' + task.unit },
          { label: '交期', value: task.dueDate }, ...(task.contact ? [{ label: '联系人', value: task.contact }] : []),
          ...(task.confirmed ? [
            { label: '辅料名称', value: task.confirmed.name }, { label: '最终规格', value: task.confirmed.specification },
            { label: '颜色', value: task.confirmed.color || '—' }, { label: '确认人', value: task.confirmed.by },
          ] : []),
        ]}/>
        <div className="mist-col">{originals(task.fileIds)}{task.confirmed && originals(task.confirmed.fileIds)}</div>
        {task.notices.map((notice, index) => <div key={notice.fileId} className="mist-row" style={{ flexWrap: 'wrap' }}>
          <span>{notice.noticeNo}</span>
          {index === task.notices.length - 1 && current && <Pill tone="ok">{uiText('当前')}</Pill>}
          <Button size="sm" variant="quiet" disabled={!getFile(notice.fileId)} onClick={() => download(notice)}>{uiText('通知单')}</Button>
          <Button size="sm" variant="quiet" loading={packaging === notice.fileId} disabled={!!packaging || !!generating || !notice.snapshot.attachments.length}
            onClick={() => void bundle(notice)}>{uiText('附件包 (zip)')}</Button>
        </div>)}
        <div className="mist-row" style={{ flexWrap: 'wrap' }}>
          {canEditRequest && !task.confirmed && <Button size="sm" onClick={() => request(task)}>{uiText('修改要求')}</Button>}
          {canWrite && !task.confirmed && !current && <Button size="sm" loading={generating === task.id} disabled={!!generating || !!packaging || w.saving || !!w.pending} onClick={() => void generate(task)}>{uiText('生成辅料通知单')}</Button>}
          {canWrite && !task.confirmed && current && <Button size="sm" onClick={() => openConfirmation(task)}>{uiText('确认辅料')}</Button>}
          {canEditRequest && task.confirmed && !task.catalogProductId && <Button size="sm" onClick={() => catalog(task)}>{uiText('转为辅料档案')}</Button>}
          {product && <TextLink onClick={() => go('products', product.id, { detail: 'full' })}>{product.sku} · {product.name}</TextLink>}
        </div>
      </div>;
    })}
    <ModuleEditorDialog spec={editor} onClose={() => setEditor(null)}/>
  </Card>;
}
