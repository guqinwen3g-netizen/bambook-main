import { businessInputInstant, businessNow } from '../../runtime/businessClock';
import { parseStrictBusinessInstant } from '../../../../../server/src/shared/mistBusinessClock';
import React from 'react';
import { Banner, Button, Dialog, Field, FormGrid, TextArea, TextInput } from '../../../../../components/mist';
import type { FulfillmentShipment } from '../../../../../server/src/shared/mistFulfillment';
import { uiText } from '../../../../../services/interfaceLanguage';
import { useOptionalMistSession } from '../../runtime/auth';
import { useMistWorkspace } from '../../runtime/workspace';
import { DraftFiles, localNow } from './fulfillmentKit';
import { useUnsavedGuard } from './useUnsavedGuard';
import { isRevisionConflictError } from './useRevisionLock';

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

const fileIdsSignature = (ids?: ReadonlyArray<string>) => [...new Set(ids ?? [])].sort().join('\0');

export function ShipmentDepartureDialog({ shipment, domestic, onClose }: { shipment: FulfillmentShipment; domestic?: boolean; onClose: () => void }) {
  const isDomestic = domestic ?? (shipment.tradeScope === 'domestic');
  const workspace = useMistWorkspace();
  const session = useOptionalMistSession();
  const canDepart = session ? session.hasPermission('shipments:write') && session.hasPermission('logistics:handle') : true;
  const hasPending = Boolean(workspace.pending || workspace.pendingCreate);
  const sourceWorkspace = React.useRef(workspace.workspace?.id);
  const liveWorkspaceIdRef = React.useRef(workspace.workspace?.id);
  liveWorkspaceIdRef.current = workspace.workspace?.id;
  const workspaceRef = React.useRef(workspace);
  workspaceRef.current = workspace;
  const readLiveRevision = () => {
    const ws = workspaceRef.current;
    const fromGetter = validRevision(ws.getLiveRevision?.());
    const fromProp = validRevision(ws.workspace?.revision);
    if (fromGetter !== undefined && fromProp !== undefined) return Math.max(fromGetter, fromProp);
    return fromGetter ?? fromProp;
  };
  const sourceShipmentIdRef = React.useRef(shipment.id);
  const openedRevisionRef = React.useRef<number | undefined>(readLiveRevision());
  const selfUploadStepsRef = React.useRef(0);
  if (sourceShipmentIdRef.current !== shipment.id) {
    sourceShipmentIdRef.current = shipment.id;
    openedRevisionRef.current = readLiveRevision();
    selfUploadStepsRef.current = 0;
  }
  const current = workspace.state?.fulfillment.shipments.find(row => row.id === shipment.id);
  const invalidSource = sourceWorkspace.current !== workspace.workspace?.id || (!!workspace.state && !current) || !!current?.hiddenCount || current?.state === 'departed' || current?.state === 'cancelled';
  // Receipt recovery or another operator can advance this record while the form still holds its opening snapshot.
  React.useEffect(() => { if (invalidSource) onClose(); }, [invalidSource, onClose]);
  const initialFileIds = shipment.fileIds ?? [];
  const [at, setAt] = React.useState(localNow), [evidence, setEvidence] = React.useState('');
  const [fileIds, setFileIds] = React.useState([...initialFileIds]);
  const initialAtRef = React.useRef(at);
  const initialFileIdsJsonRef = React.useRef(JSON.stringify(initialFileIds));
  const initialFileIdsSigRef = React.useRef(fileIdsSignature(initialFileIds));
  const liveCurrentRef = React.useRef(current);
  liveCurrentRef.current = current;
  const [busy, setBusy] = React.useState(false), [uploading, setUploading] = React.useState(false), [failure, setFailure] = React.useState('');
  const live = React.useRef(true), lock = React.useRef(false);
  React.useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const dirty = !invalidSource && canDepart && !hasPending && (evidence.trim() !== '' || at !== initialAtRef.current || JSON.stringify(fileIds) !== initialFileIdsJsonRef.current);
  const unsaved = useUnsavedGuard({ dirty });
  const inFlight = busy || uploading || workspace.saving;
  const blocked = invalidSource || !canDepart || inFlight || hasPending;
  React.useEffect(() => {
    if (!canDepart && !inFlight && !lock.current) {
      unsaved.release();
      onClose();
    }
  }, [canDepart, inFlight, unsaved.release, onClose]);
  const requestClose = () => { if (!inFlight && !lock.current) unsaved.guard(onClose); };
  const pending = workspace.pending;
  const unconfirmed = pending?.kind === 'command' && pending.workspaceId === sourceWorkspace.current && pending.command?.type === 'fulfillment.shipments.depart' && pending.command.payload.id === shipment.id;
  const submit = async () => {
    if (blocked || lock.current || !at || !evidence.trim()) return;
    const latestFileIds = liveCurrentRef.current ? liveCurrentRef.current.fileIds : shipment.fileIds;
    if (fileIdsSignature(latestFileIds) !== initialFileIdsSigRef.current) {
      setFailure(isDomestic ? '发货附件已更新，请重新打开后核对' : '出运附件已更新，请重新打开后核对');
      return;
    }
    let departureInstant: string;
    try {
      departureInstant = businessInputInstant(at);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : '请输入有效时间');
      return;
    }
    const depMs = parseStrictBusinessInstant(departureInstant);
    if (depMs === null || depMs > businessNow().getTime() + 5 * 60 * 1000) {
      setFailure(isDomestic ? '实际发货时间不能晚于当前时间' : '实际离港时间不能晚于当前时间');
      return;
    }
    const liveSentAt = (liveCurrentRef.current ?? shipment).documentsSentAt;
    if (!isDomestic && liveSentAt) {
      const sentMs = Date.parse(liveSentAt);
      if (Number.isFinite(sentMs) && depMs < sentMs) {
        setFailure('实际离港时间不能早于单证对客发送时间');
        return;
      }
    }
    const boundWorkspaceId = sourceWorkspace.current;
    const baseRevision = validRevision(openedRevisionRef.current);
    const liveRevision = readLiveRevision();
    let expectedRevision = baseRevision;
    if (baseRevision !== undefined && selfUploadStepsRef.current > 0 && liveRevision === baseRevision + selfUploadStepsRef.current) {
      openedRevisionRef.current = liveRevision;
      selfUploadStepsRef.current = 0;
      expectedRevision = liveRevision;
    }
    const command = { type: 'fulfillment.shipments.depart' as const, payload: { id: shipment.id, at: departureInstant, evidence: evidence.trim(), fileIds } };
    lock.current = true; setBusy(true); setFailure('');
    try {
      await (expectedRevision !== undefined ? workspace.run(command, { expectedRevision }) : workspace.run(command));
      if (live.current && liveWorkspaceIdRef.current === boundWorkspaceId) {
        unsaved.release();
        onClose();
      }
    } catch (error) {
      if (live.current && liveWorkspaceIdRef.current === boundWorkspaceId) {
        if (isRevisionConflictError(error)) {
          selfUploadStepsRef.current = 0;
          const refreshed = readLiveRevision();
          if (refreshed !== undefined) openedRevisionRef.current = refreshed;
        }
        setFailure(error instanceof Error ? error.message : (isDomestic ? '发货记录未保存' : '离港记录未保存'));
      }
    }
    finally { lock.current = false; if (live.current) setBusy(false); }
  };
  const titleText = isDomestic ? '登记实际发货' : shipment.mode === 'air' ? '登记实际起飞' : '登记实际离港';
  const submitLabel = isDomestic ? '登记发货' : shipment.mode === 'air' ? '登记起飞' : '登记离港';
  const timeLabel = isDomestic ? '实际发货时间' : shipment.mode === 'air' ? '实际起飞时间（ATD）' : '实际离港时间（ATD）';
  const evidenceLabel = isDomestic ? '实际发货依据' : '实际离港 / 起飞依据';
  const fileLabel = isDomestic ? '发货凭据' : '出运凭据';
  const fileHint = isDomestic ? '上传发货凭证或物流单据' : shipment.mode === 'air' ? '上传起飞通知或承运人凭据' : '上传离港通知或承运人凭据';
  const unconfirmedTitle = isDomestic ? '发货结果待核对' : '离港结果待核对';
  const failedTitle = isDomestic ? '发货记录未保存' : '离港记录未保存';
  return <><Dialog open title={uiText(titleText)} onClose={requestClose} footer={<><Button disabled={inFlight} onClick={requestClose}>{uiText(hasPending ? '关闭' : '取消')}</Button><Button variant="primary" loading={busy} disabled={blocked || !at || !evidence.trim()} data-ai-guide="shipment-departure.submit" data-ai-guide-label={uiText(submitLabel)} onClick={() => void submit()}>{uiText(submitLabel)}</Button></>}>
    {failure && <Banner tone={unconfirmed ? 'warn' : 'bad'} title={uiText(unconfirmed ? unconfirmedTitle : failedTitle)}>{failure}</Banner>}
    <FormGrid>
      <Field label={uiText(timeLabel)} required><TextInput aria-label={uiText(timeLabel)} type="datetime-local" value={at} disabled={blocked} data-ai-guide="shipment-departure.time" data-ai-guide-label={uiText(timeLabel)} onChange={event => setAt(event.target.value)} /></Field>
      <Field label={uiText(evidenceLabel)} required full><TextArea aria-label={uiText(evidenceLabel)} value={evidence} disabled={blocked} data-ai-guide="shipment-departure.basis" data-ai-guide-label={uiText(evidenceLabel)} onChange={event => setEvidence(event.target.value)} /></Field>
      <Field label={uiText(fileLabel)} full><div data-ai-guide="shipment-departure.evidence" data-ai-guide-label={uiText(fileLabel)}><DraftFiles ids={fileIds} onChange={setFileIds} onBusyChange={setUploading} onFilesUploaded={count => { if (live.current && liveWorkspaceIdRef.current === sourceWorkspace.current && sourceShipmentIdRef.current === shipment.id && count > 0) selfUploadStepsRef.current += count; }} disabled={invalidSource || !canDepart || busy || workspace.saving || hasPending} hint={fileHint} /></div></Field>
    </FormGrid>
  </Dialog>{unsaved.dialog}</>;
}
