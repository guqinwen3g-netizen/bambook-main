import React from 'react';
import { Button, CardHeader, Facts, Mono, Pill } from '../../../../components/mist';
import { materialReceiverIds, type MaterialDeliveryRow } from '../../../../server/src/shared/mistInternalFabric';
import { ui, uiText, uiUnit } from '../../../../services/interfaceLanguage';
import { useMistWorkspace } from '../runtime/workspace';
import { useOptionalMistSession } from '../runtime/auth';
import { ModuleEditorDialog, type ModuleEditorSpec } from './modules/ModuleWorkbench';
import { field, text,RecordFiles } from './modules/fulfillmentKit';
import { RecordDisclosure, shortWhen } from './modules/pageKit';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { isRevisionConflictError } from './modules/useRevisionLock';

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

const parseQtyMinor = (raw: unknown): bigint | null => {
  const s = typeof raw === 'number' ? (Number.isFinite(raw) ? String(raw) : '') : typeof raw === 'string' ? raw.trim() : '';
  if (!s || !/^\d+(?:\.\d{1,4})?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  return BigInt(whole) * 10000n + BigInt(frac.padEnd(4, '0'));
};

export function MaterialDeliveryPanel({ rows }: { rows: MaterialDeliveryRow[] }) {
  const workspace = useMistWorkspace(), session = useOptionalMistSession();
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
  const [dialog, setDialog] = React.useState<ModuleEditorSpec | null>(null);
  const activeRowKeyRef = React.useRef<string | null>(null);
  const scopeKey = `${workspace.workspace?.id ?? ''}\0${session?.sessionKey ?? session?.user?.id ?? ''}`;
  const renderedRevision = validRevision(workspace.workspace?.revision);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const workspaceRef = React.useRef(workspace);
  workspaceRef.current = workspace;
  const workspaceRunRef = React.useRef(workspace.run);
  const mountedRef = React.useRef(true);
  const activeScopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const lastReceiptRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const prevLayoutScopeRef = React.useRef(scopeKey);

  React.useLayoutEffect(() => {
    renderedRevisionRef.current = renderedRevision;
    workspaceRunRef.current = workspace.run;
    if (activeScopeRef.current !== scopeKey) {
      activeScopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      lastReceiptRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
    }
    if (
      renderedRevision !== undefined &&
      consumedRevisionRef.current !== undefined &&
      renderedRevision > consumedRevisionRef.current
    ) {
      consumedRevisionRef.current = undefined;
    }
  }, [scopeKey, renderedRevision, workspace.run]);
  const computeLiveRevision = () => {
    const fromGetter = validRevision(workspaceRef.current.getLiveRevision?.());
    const fromProp = renderedRevisionRef.current;
    const fromWorkspace = fromGetter !== undefined && fromProp !== undefined
      ? Math.max(fromGetter, fromProp)
      : (fromGetter ?? fromProp);
    const fromReceipt = lastReceiptRevisionRef.current;
    const candidate = fromWorkspace !== undefined && fromReceipt !== undefined
      ? Math.max(fromWorkspace, fromReceipt)
      : (fromReceipt ?? fromWorkspace);
    const consumed = consumedRevisionRef.current;
    if (candidate !== undefined && consumed !== undefined && candidate <= consumed) return undefined;
    return candidate;
  };
  const noteReceiptRevision = (result: unknown, usedRevision: number | undefined) => {
    const rev = validRevision((result as { revision?: unknown } | null | undefined)?.revision);
    if (rev !== undefined) {
      if (consumedRevisionRef.current !== undefined && rev > consumedRevisionRef.current) {
        consumedRevisionRef.current = undefined;
      }
      lastReceiptRevisionRef.current = lastReceiptRevisionRef.current === undefined
        ? rev
        : Math.max(lastReceiptRevisionRef.current, rev);
      return;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined
        ? usedRevision
        : Math.max(consumedRevisionRef.current, usedRevision);
    }
  };
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  React.useLayoutEffect(() => {
    if (prevLayoutScopeRef.current === scopeKey) return;
    prevLayoutScopeRef.current = scopeKey;
    activeRowKeyRef.current = null;
    setDialog(null);
  }, [scopeKey]);
  const canOrdersWrite = !!session?.hasPermission('orders:write');
  const currentUserId = session?.user?.id || '';
  const rowCanReceive = (row: MaterialDeliveryRow) =>
    row.pending !== '0'
    && !row.delivery.confirmation
    && !!workspace.state
    && materialReceiverIds(workspace.state, row).includes(currentUserId)
    && canOrdersWrite;
  const rowsRef = React.useRef(rows);
  rowsRef.current = rows;
  const canReceiveRef = React.useRef<(kind: MaterialDeliveryRow['kind'], id: string) => boolean>(() => false);
  canReceiveRef.current = (kind, id) => {
    const liveRow = rowsRef.current.find(r => r.kind === kind && r.id === id);
    return Boolean(liveRow && rowCanReceive(liveRow));
  };
  React.useEffect(() => {
    if (!dialog || !activeRowKeyRef.current || workspace.saving || workspace.pending || workspace.pendingCreate) return;
    const target = rows.find(r => `${r.kind}:${r.id}` === activeRowKeyRef.current);
    if (!target || !rowCanReceive(target)) {
      activeRowKeyRef.current = null;
      setDialog(null);
    }
  }, [dialog, rows, workspace.state, workspace.saving, workspace.pending, workspace.pendingCreate, currentUserId, canOrdersWrite]);
  if (!rows.length) return null;
  const locked = workspace.saving || !!workspace.pending || !!workspace.pendingCreate;
  return <section className="mist-col" data-material-deliveries>
    <CardHeader title={uiText('物料交接')} />
    {rows.slice().reverse().map(row => {
      const purchase = workspace.state?.fulfillment.purchases.find(p => p.id === row.purchaseId);
      const production = row.delivery.productionId ? workspace.state?.productions.find(p => p.id === row.delivery.productionId) : undefined;
      const contract = workspace.state?.fulfillment.purchases.find(p => p.id === (row.delivery.contractId ?? production?.sourcePurchaseId));
      const currentOwner = workspace.state?.orders.find(o => o.id === row.delivery.orderId);
      const receiver = row.delivery.receivingChecks?.at(-1)?.actor || row.delivery.confirmation?.actor || currentOwner?.owner || row.delivery.receiver;
      const canReceive = rowCanReceive(row);
      const status = row.outstanding === '0' ? '已退回' : row.pending !== '0' ? row.accepted !== '0' || row.rejected !== '0' ? '部分点收' : '待接收' : row.rejected !== '0' ? row.accepted !== '0' ? '部分接收' : '已拒收' : '已接收';
      const partial = row.kind === 'direct' || row.returned === '0' || !!row.delivery.receivingChecks?.length;
      const receive = () => {
        let openedRevision = computeLiveRevision();
        const capturedScope = activeScopeRef.current;
        const capturedEpoch = scopeEpochRef.current;
        const expectedReceivingRevision = row.delivery.receivingChecks?.length || 0;
        const runLocked = (command: Parameters<typeof workspace.run>[0]) => {
          if (!mountedRef.current || scopeEpochRef.current !== capturedEpoch || activeScopeRef.current !== capturedScope) {
            return Promise.reject(new Error('工作区已切换，请重新打开后核对'));
          }
          const usedRevision = openedRevision;
          const call = usedRevision !== undefined
            ? workspaceRunRef.current(command, { expectedRevision: usedRevision })
            : workspaceRunRef.current(command);
          return Promise.resolve(call).then(receipt => {
            if (mountedRef.current && scopeEpochRef.current === capturedEpoch && activeScopeRef.current === capturedScope) {
              noteReceiptRevision(receipt, usedRevision);
            }
            return receipt;
          }).catch(err => {
            if (mountedRef.current && scopeEpochRef.current === capturedEpoch && activeScopeRef.current === capturedScope && isRevisionConflictError(err)) {
              consumedRevisionRef.current = undefined;
              const refreshed = computeLiveRevision();
              if (refreshed !== undefined) openedRevision = refreshed;
            }
            throw err;
          });
        };
        activeRowKeyRef.current = `${row.kind}:${row.id}`;
        setDialog(partial ? {
          title: '物料点收', submitLabel: '保存点收', fields: [field('acceptedQuantity', '接收数量', 'number'), field('rejectedQuantity', '拒收数量', 'number'), field('evidence', '工厂点收依据', 'textarea')],
          initialValues: { acceptedQuantity: '', rejectedQuantity: 0, evidence: '' },
          submit: values => {
            if (!canReceiveRef.current(row.kind, row.id)) throw new Error('当前无权点收该物料交接');
            const liveRow = rowsRef.current.find(r => r.kind === row.kind && r.id === row.id);
            const acceptedMinor = parseQtyMinor(values.acceptedQuantity), rejectedMinor = parseQtyMinor(values.rejectedQuantity);
            const pendingMinor = parseQtyMinor(liveRow?.pending ?? row.pending);
            if (acceptedMinor === null || rejectedMinor === null || pendingMinor === null) throw new Error('接收与拒收数量须为非负有效数字，最多 4 位小数');
            if (acceptedMinor + rejectedMinor <= 0n) throw new Error('接收与拒收数量至少有一项大于零');
            if (acceptedMinor + rejectedMinor > pendingMinor) throw new Error('本次点收超过待接收数量');
            return runLocked({ type: 'fulfillment.materials.confirm', payload: { id: row.id, kind: row.kind, acceptedQuantity: Number(values.acceptedQuantity), rejectedQuantity: Number(values.rejectedQuantity), expectedReceivingRevision, evidence: text(values, 'evidence') } });
          },
        } : {
          title: '确认物料接收', submitLabel: '确认接收', fields: [field('evidence', '工厂点收依据', 'textarea')], initialValues: { evidence: '' },
          submit: values => {
            if (!canReceiveRef.current(row.kind, row.id)) throw new Error('当前无权确认该物料接收');
            return runLocked({ type: 'fulfillment.materials.confirm', payload: { id: row.id, kind: row.kind, evidence: text(values, 'evidence') } });
          },
        });
      };
      return <div className="mist-col" key={row.kind + row.id} data-material-delivery={row.id}>
        <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}><Mono preserve>{purchase?.code || row.sourcePurchaseCode || uiText('来源采购')}</Mono><span>{row.kind === 'direct' ? row.quantity : row.outstanding} {uiUnit(row.unit)}</span><Pill tone={row.outstanding === '0' ? 'neutral' : row.pending !== '0' || row.rejected !== '0' ? 'warn' : 'ok'}>{uiText(status)}</Pill></div>
        <Facts cols={2} items={[{ label: '加工单', value: contract?.code || uiText('来源不可用') }, { label: '加工厂', value: canReadSuppliers ? row.delivery.supplier : uiText('已隐藏') }, { label: '接收负责人', value: receiver }, { label: '已接收', value: `${row.accepted} ${uiUnit(row.unit)}` }, { label: '已拒收', value: `${row.rejected} ${uiUnit(row.unit)}` }, { label: '待接收', value: `${row.pending} ${uiUnit(row.unit)}` }, ...(row.returned !== '0' ? [{ label: '已退回', value: `${row.returned} ${uiUnit(row.unit)}` }] : [])]} />
        <RecordDisclosure title="交接记录"><Facts cols={2} items={[{ label: '路径', value: uiText(row.kind === 'issue' ? '仓库发料' : '供应商直送') }, { label: '交接地点', value: maskSupplierLocation(row.location, workspace.state, canReadSuppliers, { factory: row.delivery.supplier, isFactorySite: row.kind === 'direct' }) }, { label: '发料日期', value: shortWhen(row.at) }]} /><p>{maskText(row.evidence)}</p>{!!row.fileIds?.length&&<RecordFiles ids={row.fileIds}/>}{row.delivery.confirmation && <><div>{row.delivery.confirmation.actor} · {shortWhen(row.delivery.confirmation.at)}</div><p>{maskText(row.delivery.confirmation.evidence)}</p></>}{row.delivery.receivingChecks?.map(check => <div className="mist-col" key={check.id}><div>{check.actor} · {shortWhen(check.at)}</div><Facts cols={2} items={[{ label: '接收数量', value: `${check.acceptedQuantity} ${uiUnit(row.unit)}` }, { label: '拒收数量', value: `${check.rejectedQuantity} ${uiUnit(row.unit)}` }]} /><p>{maskText(check.evidence)}</p></div>)}</RecordDisclosure>
        {canReceive
          ? <Button disabled={locked} onClick={receive}>{uiText(partial ? '登记点收' : '确认接收')}</Button>
          : row.pending !== '0' && !row.delivery.confirmation && <span className="mist-note" data-receive-owner-hint>{ui`待订单负责人（${receiver || uiText('指定接收人')}）登记点收`}</span>}
      </div>;
    })}
    <ModuleEditorDialog spec={dialog} onClose={() => setDialog(null)} />
  </section>;
}
