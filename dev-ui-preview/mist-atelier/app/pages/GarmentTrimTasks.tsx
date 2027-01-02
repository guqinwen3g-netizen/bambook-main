import React from 'react';
import { View } from '../../../../types';
import { Button, Card, CardHeader, Facts, Pill, TextLink } from '../../../../components/mist';
import { trimNoticeCurrent, trimTaskChangeBlocker, type GarmentTrimTask, type TrimNotice } from '../../../../server/src/shared/mistGarmentTrimTasks';
import type { MarketSupplier } from '../../../../server/src/shared/mistMarket';
import { relationHoldReason, supplierRelationArchivedReason } from '../../../../server/src/shared/mistRelationHold';
import { isServiceSupplier, productionSupplierUnavailableReason, supplierBusinessDay } from '../../../../server/src/shared/mistSupplierStatus';
import type { MistDev } from '../../../../server/src/shared/mistWorkspace';
import { uiText } from '../../../../services/interfaceLanguage';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { businessNow } from '../runtime/businessClock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';
import { useOptionalMistSession } from '../runtime/auth';
import { FailureNotice } from '../runtime/FailureNotice';
import { FileName } from '../runtime/files';
import { useMistWorkspace } from '../runtime/workspace';
import { useNav } from '../nav';
import { developmentNoticeBundle } from './developmentNoticeBundle';
import { downloadGeneratedBlob } from '../runtime/exportRequests';
import { ModuleEditorDialog, moduleFileIds, type ModuleEditorSpec } from './modules/ModuleWorkbench';
import { useRouteScope } from './modules/useRouteDraft';
import type { MistCommand } from '../../../../server/src/shared/mistWorkspace';
import { isRevisionConflictError, useRevisionLock, validRevision, type RevisionLockSnapshot as LockSnapshot } from './modules/useRevisionLock';
import { isDevWritableInScope } from './DevListPage';


export function GarmentTrimTasks({ dev }: { dev: MistDev }) {
  const w = useMistWorkspace(), session = useOptionalMistSession(), { go } = useNav(), scope = useRouteScope();
  const [editor, setEditor] = React.useState<ModuleEditorSpec | null>(null);
  const editorPermRef = React.useRef<'editRequest' | 'write' | null>(null);
  const [packaging, setPackaging] = React.useState(''), [generating, setGenerating] = React.useState(''), [failure, setFailure] = React.useState('');
  const lock = React.useRef<symbol | null>(null);
  const activeDevIdRef = React.useRef(dev.id);
  React.useLayoutEffect(() => {
    activeDevIdRef.current = dev.id;
  }, [dev.id]);
  const scopeKey = `${w.workspace?.id ?? ''}\0${session?.sessionKey || ''}\0${session?.user?.id || ''}`;
  const resetTransient = () => {
    lock.current = null;
    editorPermRef.current = null;
    setEditor(null);
    setGenerating('');
    setPackaging('');
    setFailure('');
  };
  const wRef = React.useRef(w);
  wRef.current = w;
  const revLock = useRevisionLock(scopeKey, validRevision(w.workspace?.revision), resetTransient, w.getLiveRevision);
  const liveRevisionRef = React.useRef(w.workspace?.revision);
  liveRevisionRef.current = w.workspace?.revision;
  type UploadBox = { count: number };
  const foldUploadLock = (baseSnap: LockSnapshot, uploadBox?: UploadBox): LockSnapshot => {
    if (!uploadBox || baseSnap.expectedRevision === undefined || uploadBox.count <= 0) return baseSnap;
    const fromGetter = validRevision(wRef.current.getLiveRevision?.());
    const fromProp = revLock.resolveRevision(liveRevisionRef.current);
    const liveRev = fromGetter !== undefined && fromProp !== undefined ? Math.max(fromGetter, fromProp) : (fromGetter ?? fromProp);
    if (liveRev === baseSnap.expectedRevision + uploadBox.count) {
      baseSnap.expectedRevision = liveRev;
      uploadBox.count = 0;
    }
    return baseSnap;
  };
  const runWithLock = async (command: MistCommand, snap: LockSnapshot, uploadBox?: UploadBox) => {
    if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('页面状态已切换，请重新打开后操作');
    foldUploadLock(snap, uploadBox);
    try {
      const receipt = snap.expectedRevision !== undefined
        ? await wRef.current.run(command, { expectedRevision: snap.expectedRevision })
        : await wRef.current.run(command);
      revLock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
      return receipt;
    } catch (err) {
      if (isRevisionConflictError(err) && uploadBox) uploadBox.count = 0;
      revLock.refreshOnConflict(snap, err);
      throw err;
    }
  };
  React.useEffect(() => {
    resetTransient();
  }, [dev.id]);
  const today = supplierBusinessDay(businessNow());
  const allSuppliers = w.state?.market?.suppliers ?? [];
  const supplierBlockReasonFor = (srcState: typeof w.state, row: MarketSupplier, hideSup: boolean) =>
    productionSupplierUnavailableReason(row, supplierBusinessDay(businessNow()))
    || (srcState ? supplierRelationArchivedReason(srcState, row.id, hideSup) : '')
    || (srcState ? relationHoldReason(srcState, { supplierId: row.id }, hideSup) : '');
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const hiddenTrimNames = React.useMemo(
    () => collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }, w.state ? hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).hiddenTerms : undefined),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskTrimText = (raw?: string | null) => (raw && hiddenTrimNames.length ? replaceHiddenCounterpartyNames(raw, hiddenTrimNames) : raw || '');
  const trimHasHidden = (raw?: string | null) => Boolean(raw && hiddenTrimNames.length && maskTrimText(raw) !== raw);
  const supplierBlockReason = (row: MarketSupplier) => supplierBlockReasonFor(w.state, row, !canReadSuppliers);
  const suppliers = allSuppliers.filter(row => !supplierBlockReason(row));
  const devWritable = isDevWritableInScope(dev, w.state, w.workspace?.access, session?.user?.id || '');
  const tasks = dev.trimTasks ?? [], canWrite = session?.hasPermission('products:write') && devWritable && !trimTaskChangeBlocker(dev);
  const canEditRequest = canWrite && session?.hasPermission('suppliers:read');
  const canOpenProducts = !session?.canAccessView || session.canAccessView(View.Products);
  const liveStateRef = React.useRef(w.state);
  const liveCanReadSuppliersRef = React.useRef(canReadSuppliers);
  const liveCanWriteRef = React.useRef(canWrite);
  const liveCanEditRequestRef = React.useRef(canEditRequest);
  liveStateRef.current = w.state;
  liveCanReadSuppliersRef.current = canReadSuppliers;
  liveCanWriteRef.current = canWrite;
  liveCanEditRequestRef.current = canEditRequest;
  React.useEffect(() => {
    if (w.saving || lock.current || !editor) return;
    const allowed = editorPermRef.current === 'write' ? canWrite : canEditRequest;
    if (!allowed) {
      editorPermRef.current = null;
      setEditor(null);
    }
  }, [w.saving, editor, canWrite, canEditRequest]);
  const getFile = (id: string) => w.state?.files.find(file => file.id === id);
  const originals = (ids: string[]) => ids.map(id => {
    const file = getFile(id);
    return file ? <FileName key={id} file={file} label={maskTrimText(file.name)} formatName={maskTrimText}/> : null;
  });
  const wsLocked = w.saving || !!w.pending || !!w.pendingCreate;
  const actionLocked = wsLocked || !!generating || !!packaging;
  const request = (task?: GarmentTrimTask) => {
    if (actionLocked) return;
    const snap = revLock.capture();
    const uploadBox: UploadBox = { count: 0 };
    const buildRequestSupplierOptions = () => {
      const liveState = liveStateRef.current;
      const hideSup = !liveCanReadSuppliersRef.current;
      const rows = (liveState?.market?.suppliers ?? []).filter(row =>
        !supplierBlockReasonFor(liveState, row, hideSup)
        || (!!task?.supplierId && row.id === task.supplierId && !isServiceSupplier(row)),
      );
      return rows.map(row => {
        const reason = supplierBlockReasonFor(liveState, row, hideSup);
        return { value: row.id, label: reason ? `${row.name} · ${uiText('原供应商')}（${uiText(reason)}）` : row.name, preserveLabel: true };
      });
    };
    editorPermRef.current = 'editRequest';
    setEditor({
      title: task ? '修改辅料任务' : '安排辅料任务', submitLabel: '保存任务',
      onFilesUploaded: count => { if (revLock.isCurrent(snap.scope, snap.epoch) && count > 0) uploadBox.count += count; },
      fields: [
        { key: 'requirements', label: '开发要求', type: 'textarea', required: true },
        {
          key: 'supplierId', label: '供应商', type: 'select', required: true,
          options: buildRequestSupplierOptions(),
          optionsOf: () => buildRequestSupplierOptions(),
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
        const supplier = (liveStateRef.current?.market?.suppliers ?? []).find(row => row.id === value);
        const contact = supplier?.contacts?.find(row => row.primary) ?? supplier?.contacts?.[0];
        return { contact: contact?.name ?? '' };
      },
      submit: values => {
        if (!liveCanEditRequestRef.current) throw new Error('当前账号无权安排或修改辅料任务');
        const liveState = liveStateRef.current;
        const hideSup = !liveCanReadSuppliersRef.current;
        const pickedSupplierId = String(values.supplierId ?? '');
        const pickedSupplier = (liveState?.market?.suppliers ?? []).find(row => row.id === pickedSupplierId);
        if (!pickedSupplier) throw new Error('所选供应商不存在，请重新选择');
        const retainingOriginal = Boolean(task?.supplierId && pickedSupplier.id === task.supplierId);
        if (isServiceSupplier(pickedSupplier)) throw new Error('服务商不能作为生产供应商');
        if (!retainingOriginal) {
          const reason = supplierBlockReasonFor(liveState, pickedSupplier, hideSup);
          if (reason) throw new Error(reason);
        }
        const rawQty = String(values.quantity ?? '').trim();
        const qtyNum = Number(rawQty);
        if (!/^\d+(?:\.\d{1,4})?$/.test(rawQty) || !Number.isFinite(qtyNum) || !(qtyNum > 0) || qtyNum > 1e9) {
          throw new Error('数量须为大于 0 且不超过 1,000,000,000 的有效数字');
        }
        const dueDate = String(values.dueDate ?? '').trim();
        if (!isCalendarDay(dueDate)) throw new Error('交期日期无效');
        return runWithLock({
          type: 'development.trimTask.save', payload: {
            devId: dev.id, ...(task ? { taskId: task.id } : {}), requirements: String(values.requirements ?? ''),
            supplierId: pickedSupplierId, contact: String(values.contact ?? ''), quantity: rawQty,
            unit: String(values.unit ?? ''), dueDate, fileIds: moduleFileIds(values.fileIds),
          },
        }, snap, uploadBox);
      },
    });
  };
  const openConfirmation = (task: GarmentTrimTask) => {
    if (actionLocked) return;
    const snap = revLock.capture();
    const uploadBox: UploadBox = { count: 0 };
    editorPermRef.current = 'write';
    setEditor({
      title: '确认辅料', submitLabel: '确认', description: task.code + ' · ' + (canReadSuppliers ? task.supplierName : uiText('已隐藏')),
      onFilesUploaded: count => { if (revLock.isCurrent(snap.scope, snap.epoch) && count > 0) uploadBox.count += count; },
      fields: [
        { key: 'name', label: '辅料名称', required: true }, { key: 'specification', label: '最终规格', type: 'textarea', required: true },
        { key: 'color', label: '颜色' }, { key: 'fileIds', label: '最终原件', type: 'files' },
      ],
      initialValues: { name: '', specification: '', color: '', fileIds: '' },
      submit: values => {
        if (!liveCanWriteRef.current) throw new Error('当前账号无权确认辅料');
        return runWithLock({
          type: 'development.trimTask.confirm', payload: {
            devId: dev.id, taskId: task.id, name: String(values.name ?? ''), specification: String(values.specification ?? ''),
            color: String(values.color ?? ''), fileIds: moduleFileIds(values.fileIds),
          },
        }, snap, uploadBox);
      },
    });
  };
  const catalog = (task: GarmentTrimTask) => {
    if (actionLocked) return;
    const snap = revLock.capture();
    editorPermRef.current = 'editRequest';
    setEditor({
      title: '转为辅料档案', submitLabel: '建立档案', fields: [{ key: 'sku', label: '公司产品编码', required: true }],
      initialValues: { sku: '' }, description: maskTrimText(task.confirmed?.name),
      submit: values => {
        if (!liveCanEditRequestRef.current) throw new Error('当前账号无权转为辅料档案');
        return runWithLock({
          type: 'development.trimTask.catalog', payload: { devId: dev.id, taskId: task.id, sku: String(values.sku ?? '') },
        }, snap);
      },
    });
  };
  const generate = async (task: GarmentTrimTask) => {
    if (lock.current || actionLocked || !liveCanEditRequestRef.current) return;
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
    if (!liveCanReadSuppliersRef.current) return;
    const file = getFile(notice.fileId);
    if (!file) return;
    setFailure('');
    void w.downloadFile({ ...file, name: maskTrimText(file.name) }).catch(error => { if (scope.isCurrent()) setFailure(error instanceof Error ? error.message : String(error)); });
  };
  const bundle = async (notice: TrimNotice) => {
    if (lock.current || !w.state || !liveCanReadSuppliersRef.current) return;
    const snap = revLock.capture();
    const devId = dev.id;
    const stillCurrent = () => revLock.isCurrent(snap.scope, snap.epoch) && activeDevIdRef.current === devId && scope.isCurrent() && liveCanReadSuppliersRef.current;
    const token = Symbol('trim-bundle');
    lock.current = token;
    setFailure('');
    setPackaging(notice.fileId);
    try {
      const result = await developmentNoticeBundle(notice, w.state.files, w.readFile, stillCurrent, maskTrimText);
      if (!stillCurrent()) return;
      downloadGeneratedBlob(new Blob([new Uint8Array(result.bytes).buffer], { type: 'application/zip' }), result.name, { revokeAfter: 30_000 });
    } catch (error) {
      if (stillCurrent()) setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      if (lock.current === token) lock.current = null;
      if (revLock.isCurrent(snap.scope, snap.epoch) && activeDevIdRef.current === devId && scope.isCurrent()) {
        setPackaging(current => current === notice.fileId ? '' : current);
      }
    }
  };
  if (!tasks.length && !canEditRequest && !editor) return null;
  return <Card aria-label={uiText('辅料任务')}>
    <CardHeader title={uiText('辅料任务')} tools={canEditRequest ?
      <Button size="sm" onClick={() => request()} disabled={actionLocked || !suppliers.length}>{uiText('安排辅料任务')}</Button> : undefined}/>
    {failure && <FailureNotice title="辅料操作未完成" detail={failure}/>}
    {tasks.map(task => {
      const current = !!w.state && trimNoticeCurrent(w.state, dev, task);
      const product = w.state?.market.products.find(row => row.id === task.catalogProductId);
      return <div key={task.id} className="mist-section" data-trim-task={task.id}>
        <div className="mist-row" style={{ flexWrap: 'wrap' }}>
          <strong>{task.code} · {canReadSuppliers ? task.supplierName : uiText('已隐藏')}</strong>
          <Pill tone={task.confirmed ? 'ok' : 'neutral'}>{uiText(task.confirmed ? '已确认' : '待确认')}</Pill>
        </div>
        <Facts items={[
          { label: '开发要求', value: maskTrimText(task.requirements) }, { label: '数量', value: task.quantity + ' ' + task.unit },
          { label: '交期', value: task.dueDate }, ...(canReadSuppliers && task.contact ? [{ label: '联系人', value: maskTrimText(task.contact) }] : []),
          ...(task.confirmed ? [
            { label: '辅料名称', value: maskTrimText(task.confirmed.name) }, { label: '最终规格', value: maskTrimText(task.confirmed.specification) },
            { label: '颜色', value: maskTrimText(task.confirmed.color) || '—' }, { label: '确认人', value: task.confirmed.by },
          ] : []),
        ]}/>
        <div className="mist-col">{originals(task.fileIds)}{task.confirmed && originals(task.confirmed.fileIds)}</div>
        {task.notices.map((notice, index) => <div key={notice.fileId || `${notice.noticeNo}:${index}`} className="mist-row" style={{ flexWrap: 'wrap' }}>
          <span>{notice.noticeNo}</span>
          {index === task.notices.length - 1 && current && <Pill tone="ok">{uiText('当前')}</Pill>}
          <Button size="sm" variant="quiet" disabled={!canReadSuppliers || !notice.fileId || !getFile(notice.fileId)} onClick={() => download(notice)}>{uiText('通知单')}</Button>
          <Button size="sm" variant="quiet" loading={Boolean(packaging) && packaging === notice.fileId} disabled={!canReadSuppliers || !notice.fileId || !!packaging || !!generating || !notice.snapshot.attachments.length}
            onClick={() => void bundle(notice)}>{uiText('附件包 (zip)')}</Button>
        </div>)}
        <div className="mist-row" style={{ flexWrap: 'wrap' }}>
          {canEditRequest && !task.confirmed && <Button size="sm" disabled={actionLocked || trimHasHidden(task.requirements) || trimHasHidden(task.contact)} title={trimHasHidden(task.requirements) || trimHasHidden(task.contact) ? uiText('含保密往来方信息，当前不可编辑') : undefined} onClick={() => { if (!trimHasHidden(task.requirements) && !trimHasHidden(task.contact)) request(task); }}>{uiText('修改要求')}</Button>}
          {canEditRequest && !task.confirmed && !current && <Button size="sm" loading={generating === task.id} disabled={actionLocked} data-ai-sensitive="true" onClick={() => void generate(task)}>{uiText('生成辅料通知单')}</Button>}
          {canWrite && !task.confirmed && current && <Button size="sm" disabled={actionLocked} data-ai-sensitive="false" onClick={() => openConfirmation(task)}>{uiText('确认辅料')}</Button>}
          {canEditRequest && task.confirmed && !task.catalogProductId && <Button size="sm" disabled={actionLocked} onClick={() => catalog(task)}>{uiText('转为辅料档案')}</Button>}
          {product && (canOpenProducts ? <TextLink onClick={() => go('products', product.id, { detail: 'full' })}>{product.sku} · {maskTrimText(product.name)}</TextLink> : <span className="mist-note">{product.sku} · {maskTrimText(product.name)}</span>)}
        </div>
      </div>;
    })}
    <ModuleEditorDialog spec={editor} onClose={() => { editorPermRef.current = null; setEditor(null); }}/>
  </Card>;
}
