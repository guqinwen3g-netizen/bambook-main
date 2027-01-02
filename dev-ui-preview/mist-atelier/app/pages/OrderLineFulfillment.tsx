import { interfaceLocale, uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
/** 条目履约：固定身份信息 → 阶段轨迹（当前步唯一展开）→ 分批与尾数。只读推导，动作回到各自模块。 */
import React from 'react';
import {orderLocked} from './OrderTermination';
import { Banner, Button, Facts, Mono, Pill, TextLink } from '../../../../components/mist';
import { breakdownSummary, type OrderLineBreakdown } from '../../../../server/src/shared/mistOrderBreakdown';
import { CLOSE_SETTLEMENT_HINT, approvedOverShip, closureLabel, lineToleranceStatus, overShipLabel, pendingOverShip, type ClosableLine, type OverShipRequest } from '../../../../server/src/shared/mistOrderClosure';
import { LineCloseDialog } from './OrderLineClose';
import type { MistOrder, MistOrderLine, MistState } from '../../../../server/src/shared/mistWorkspace';
import type { OrderGovernanceFields } from '../../../../server/src/shared/mistOrderGovernance';
import { formatOrderQuantity } from './orderAmounts';
import { currentLineStage, isDirectFabricLine, lineShipping, lineStages, lineTrackLabel, type LineStage } from './orderLineTrack';
import { orderLineSampleGateSummary } from '../../../../server/src/shared/mistOrderSampleGate';
import { garmentFulfillmentLabel, cmtIncludedLabel } from './GarmentFulfillmentFields';
import { DetailBlock } from './modules/pageKit';
import { isDomesticShipment } from '../../../../server/src/shared/mistDomesticTrade';
import { OrderClosureHistory } from './OrderClosureHistory';
import { shipmentStage, shipmentStageLabel } from './modules/ShipmentsPage';
import { useOptionalMistSession } from '../runtime/auth';
import * as mistWorkspace from '../runtime/workspace';
import { isRevisionConflictError, validRevision } from './modules/useRevisionLock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import type { View } from '../../../../types';

function useSafeOptionalMistWorkspace() {
  return Object.prototype.hasOwnProperty.call(mistWorkspace, 'useOptionalMistWorkspace')
    ? mistWorkspace.useOptionalMistWorkspace()
    : undefined;
}

const STATE_LABEL: Record<LineStage['state'], string> = { done: '已完成', now: '进行中', todo: '未开始', blocked: '受阻' };

function localizedOverShipLabel(r: OverShipRequest, unit?: string): string {
  if (interfaceLocale() !== 'en-US') return overShipLabel(r, unit);
  const status = uiText(r.status === 'approved' ? '已批准' : r.status === 'pending' ? '待审批' : '已退回');
  const fmt = (n: number) => Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 4 }) : String(n);
  const u = unit?.trim() ? ` ${unit.trim()}` : '';
  const base = ui`${status}：累计可出 ${fmt(r.quantity)}${u}（溢装上限 ${fmt(r.max)}${u}，超出 ${fmt(r.excess)}${u}），${r.reason}`;
  return r.note ? ui`${base}；审批意见：${r.note}` : base;
}

export function OrderLineFulfillment({ state, order, line, go, canReadShipping = true, workspaceRevision, onCloseLine }: { state: MistState; order: MistOrder & { governance?: OrderGovernanceFields }; line: MistOrderLine; go: (view: string, id?: string, target?: Record<string, string | undefined>) => void; canReadShipping?: boolean; workspaceRevision?: number; onCloseLine?: (reason: string, expectedRevision?: number) => Promise<unknown> }) {
  const locale = useInterfaceLanguage();
  const session = useOptionalMistSession();
  const ws = useSafeOptionalMistWorkspace();
  const wsLocked = Boolean(ws?.saving || ws?.pending || ws?.pendingCreate);
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskText = React.useCallback((raw?: string | null) => {
    if (!raw) return '';
    return hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : raw;
  }, [hiddenNames]);
  const maxLiveRev = () => {
    const revs = [validRevision(ws?.getLiveRevision?.()), validRevision(workspaceRevision), validRevision(ws?.workspace?.revision)].filter((r): r is number => r !== undefined);
    return revs.length ? Math.max(...revs) : undefined;
  };
  const canOpenView = (view: string) => !session?.canAccessView || session.canAccessView(view.split('/')[0] as View);
  const isEn = locale === 'en-US';
  const listSep = isEn ? ', ' : '、';
  const stages = lineStages(state, order, line), shipping = lineShipping(state, line);
  const directFabric = isDirectFabricLine(state, order, line);
  const directSuppliers = directFabric ? [...new Set((state.fulfillment?.purchases || []).filter(purchase => purchase.orderId === order.id && purchase.lineId === line.id && purchase.state !== 'cancelled').map(purchase => canReadSuppliers ? purchase.supplier : (purchase.supplier ? uiText('已隐藏') : '')).filter(Boolean))] : [];
  const tolerance = lineToleranceStatus(state, order, line), closure = tolerance.closure;
  const closed=closure?.status==='closed',current=closed?null:currentLineStage(stages);
  const scopeKey = `${session?.sessionKey ?? ''}\0${session?.user?.id ?? ''}\0${ws?.workspace?.id ?? ''}\0${line.id}`;
  const [openKey, setOpenKey] = React.useState(current?.key), [closing, setClosing] = React.useState(false);
  const [closeBusy, setCloseBusy] = React.useState(false), [closeFailed, setCloseFailed] = React.useState(false);
  const closeRevisionRef = React.useRef<number | undefined>(undefined);
  const closeBusyRef = React.useRef(false);
  const opEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; opEpochRef.current += 1; closeBusyRef.current = false; };
  }, []);
  React.useEffect(() => {
    setOpenKey(current?.key);
  }, [current?.key]);
  React.useEffect(() => {
    opEpochRef.current += 1;
    closeRevisionRef.current = undefined;
    closeBusyRef.current = false;
    setCloseBusy(false);
    setCloseFailed(false);
    setClosing(false);
  }, [scopeKey]);
  React.useEffect(() => {
    if (!onCloseLine && !closeBusy && !closeBusyRef.current && !closeFailed) {
      closeRevisionRef.current = undefined;
      setClosing(false);
    }
  }, [!!onCloseLine, closeBusy, closeFailed]);
  const open = stages.find(stage => stage.key === openKey) || current;
  const factories = [...new Set(state.productions.filter(job => job.lineId === line.id && !job.closed).map(job => canReadSuppliers ? job.factory : (job.factory ? uiText('已隐藏') : '')).filter(Boolean))];
  const spec = (line as MistOrderLine & { specification?: string }).specification;
  const contract = order.governance?.contract, displayUnit = uiUnit(line.unit), q = formatOrderQuantity;
  const unitSuffix = displayUnit ? ` ${displayUnit}` : '';
  const fmtQty = (n: number) => `${q(n)}${unitSuffix}`;
  const sourceTarget = (stage: LineStage) => stage.target && canOpenView(stage.target.view) ? (() => go(stage.target!.view, stage.target!.view === 'production-board' ? undefined : stage.target!.id, { orderLineId: line.id, ...(stage.target!.section ? { section: stage.target!.section } : {}), ...(stage.target!.view === 'production-board' ? { productionId: stage.target!.id } : {}) })) : undefined;
  const variance = shipping.departed
    ? `${uiText(shipping.variance > 0 ? '溢装 +' : shipping.variance < 0 ? '短装 ' : '足量 ')}${shipping.variance ? fmtQty(shipping.variance) : ''}${shipping.variancePercent !== null && shipping.variance ? `${isEn ? ' (' : '（'}${shipping.variancePercent > 0 ? '+' : ''}${shipping.variancePercent}%${isEn ? ')' : '）'}` : ''}`
    : uiText('尚未离港');
  return <div className="mist-col" style={{ gap: 14 }} data-line-fulfillment={line.id}>
    <Facts cols={2} items={[
      { label: '订单 · 客户', value: <><Mono>{order.code}</Mono> · {canReadCustomers ? order.customer : (order.customer ? uiText('已隐藏') : '—')}</> },
      { label: 'PO / 合同号', value: contract?.kind === 'internal' ? maskText(contract.internalPurpose) || uiText('内部用途待填') : maskText(contract?.poNumber) || uiText('待补充') },
      { label: order.type === 'fabric' ? '面料规格与分色' : '规格 / 分色分码', value: <><span>{maskText(spec || `${line.style} · ${line.name}`)}</span><span className="mist-cell-sub" data-line-breakdown-summary>{maskText(breakdownSummary((line as MistOrderLine & { breakdown?: OrderLineBreakdown }).breakdown, displayUnit))}</span></> },
      { label: '订单数量', value: fmtQty(line.qty) },
      { label: '履约模式', value: order.type==='garment'?garmentFulfillmentLabel(line):lineTrackLabel(order, directFabric) },
      ...(order.type==='garment'?[{label:'CMT 包含',value:cmtIncludedLabel(line)}]:[]),
      { label: '样品要求', value: orderLineSampleGateSummary(order.type, line.sampleGate) },
      directFabric
        ? { label: '供应商', value: directSuppliers.length ? directSuppliers.join(listSep) : uiText('待指定') }
        : { label: '工厂分支', value: factories.length ? factories.join(listSep) : uiText('尚未开立生产') },
    ]} />
    <div className="mist-col" style={{ gap: 8 }}>
      {closure && <Banner variant="status" tone={closure.status === 'closed' ? 'ok' : closure.status === 'pending' ? 'warn' : 'bad'} title={uiText(closure.status === 'closed' ? '条目已结案' : closure.status === 'pending' ? '结案待审批' : '结案申请已退回')}><span data-line-closure={closure.status}>{maskText(closureLabel(closure))}</span>{closure.status !== 'rejected' && <span className="mist-note">{uiText(" · 不能再建出运或改数量；")}{uiText(CLOSE_SETTLEMENT_HINT)}</span>}</Banner>}
      <div className="mist-row"><b className="mist-h3">{uiText("阶段轨迹")}</b><span className="mist-spacer" />{closed?<Pill tone="neutral">{uiText('条目已结案')}</Pill>:orderLocked(order)?<Pill tone="neutral">{uiText(order.state)}</Pill>:current ? <Pill tone={current.state === 'blocked' ? 'bad' : 'accent'}>{uiText("当前：")}{uiText(current.label)}</Pill> : <Pill tone="ok">{uiText("已完成出运")}</Pill>}</div>
      <nav className="mist-line-track" aria-label={uiText("条目阶段")} style={{ ['--mist-steps' as string]: stages.length }}>
        {stages.map(stage => <button key={stage.key} type="button" data-state={closed?(stage.state==='done'?'done':undefined):stage.state === 'todo' ? undefined : stage.state === 'now' && stage.key !== current?.key ? 'partial' : stage.state} aria-current={stage.key === current?.key ? 'step' : undefined} aria-pressed={stage.key === open?.key} onClick={() => setOpenKey(stage.key)}><b>{uiText(stage.label)}</b><small>{stage.caption ? uiText(stage.caption) : (closed&&stage.state!=='done'?uiText('未完成'):uiText(STATE_LABEL[stage.state]))}</small></button>)}
      </nav>
      {open && <div className="mist-col" style={{ gap: 6 }} data-stage-open={open.key}>
        {open.state === 'blocked'&&!closed ? <Banner variant="notice" tone="bad" title={ui`${open.label}受阻`} actions={sourceTarget(open) && <Button onClick={sourceTarget(open)!}>{uiText("去处理")}</Button>}>{maskText(open.reason)}</Banner>
          : <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}><span className="mist-note">{uiText(open.label)} · {closed?uiText(open.state==='done'?'已完成':'未完成'):uiText(STATE_LABEL[open.state])}{open.caption ? ` · ${uiText(open.caption)}` : ''}{uiText(!closed&&open.key !== current?.key && open.state === 'todo' ? '（前序阶段完成后解锁）' : '')}</span><span className="mist-spacer" />{(!closed||open.target?.id)&&sourceTarget(open) && <Button variant="quiet" onClick={sourceTarget(open)!}>{uiText("查看来源记录")}</Button>}</div>}
      </div>}
    </div>
    <DetailBlock title={uiText("分批与尾数")}>
      <Facts cols={2} items={[
        { label: '订单数量', value: fmtQty(shipping.ordered) },
        { label: '已排出运', value: fmtQty(shipping.planned) },
        { label: '已离港', value: fmtQty(shipping.departed) },
        { label: '短溢装', value: <span className={shipping.variance < 0 && shipping.departed ? 'mist-tone-warn' : undefined}>{variance}</span> },
        { label: '溢短装条款', value: <span data-line-tolerance>{order.replacementSource?uiText('按批准数量'):tolerance.text}</span> },
        { label: '允许范围', value: <span data-line-range>{q(tolerance.min)} – {q(tolerance.max)}{unitSuffix}</span> },
        { label: '未排数量', value: fmtQty(tolerance.remaining) },
        { label: '范围判断（含已排未离港）', value: <span data-line-verdict={tolerance.verdict} className={tolerance.verdict === 'within' ? undefined : 'mist-tone-warn'}>{!tolerance.planned ? uiText('尚未排出运') : tolerance.verdict === 'within' ? uiText('在允许范围内') : tolerance.verdict === 'over' ? ui`超出溢装上限 ${q(tolerance.planned - tolerance.max)} ${displayUnit}`.replace(/\s{2,}/g, ' ').trim() : ui`低于短装下限 ${q(tolerance.min - tolerance.planned)} ${displayUnit}`.replace(/\s{2,}/g, ' ').trim()}</span> },
        { label: '已批准超量额度', value: <span data-line-overship-approved>{approvedOverShip(line) > tolerance.max ? ui`累计可出 ${q(approvedOverShip(line))} ${displayUnit}（超出溢装上限 ${fmtQty(approvedOverShip(line) - tolerance.max)}）`.replace(/ +（/g, '（').replace(/ +\(/g, ' (').replace(/\s{2,}/g, ' ').trim() : uiText('无')}</span> },
      ]} />
      <OrderClosureHistory line={line} state={state}/>
      {((line as ClosableLine).overShips || []).length > 0 && <div className="mist-col" style={{ gap: 4 }} role="list" aria-label={uiText("超量出运审批记录")}>{((line as ClosableLine).overShips || []).map(r => <div key={r.id} role="listitem" data-overship-request={r.status} className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}><Pill tone={r.status === 'approved' ? 'ok' : r.status === 'pending' ? 'warn' : 'bad'}>{uiText("超量出运")}</Pill><span className="mist-muted">{maskText(localizedOverShipLabel(r, displayUnit))}</span><span className="mist-spacer" /><span className="mist-note">{r.requesterName}{uiText(r.decidedName ? ` → ${r.decidedName}` : '')}</span></div>)}</div>}
      {shipping.shipments.length > 0 && <div className="mist-col" style={{ gap: 4 }}>{shipping.shipments.map(row => {
        const full = state.fulfillment?.shipments.find(s => s.id === row.id);
        const stageText = full
          ? shipmentStageLabel(full, shipmentStage(state, full), isDomesticShipment(state, full))
          : row.delivered ? '客户已签收' : row.arrival ? '已到港' : row.state === 'departed' ? '已出运' : row.state === 'ready' ? '待出运' : '准备中';
        return <div key={row.id} className="mist-row" style={{ gap: 8 }}>{canReadShipping ? <TextLink onClick={() => go('shipments', row.id)}><Mono>{row.code}</Mono></TextLink> : <Mono>{row.code}</Mono>}<span className="mist-muted">{uiText(stageText)} · {uiText(row.plannedDate || '计划日未定')}</span><span className="mist-spacer" /><span className="mist-num">{fmtQty(row.quantity)}</span></div>;
      })}</div>}
      {onCloseLine&&!orderLocked(order)&&closure?.status!=='closed'&&closure?.status!=='pending'&&(!order.replacementSource||Math.round(tolerance.departed*10000)===Math.round(line.qty*10000))&&(() => {
        const activePlans = (state.fulfillment?.shippingPlans || []).filter(p => p.state === 'planned' && p.lines?.some(l => l.lineId === line.id));
        const closeBlocker = order.governance?.status !== 'approved'
          ? uiText('订单主单尚未批准')
          : order.governance?.changeDraft?.status === 'pending'
            ? uiText('订单有待审批的变更，请先处理变更审批')
            : pendingOverShip(line)
              ? uiText('该条目有待审批的超量出运申请，请先处理超量审批后再结案')
              : tolerance.open.length > 0
                ? ui`还有未离港出运：${tolerance.open.map(s => s.code).join(listSep)}`
                : activePlans.length > 0
                  ? ui`还有活跃出运计划：${activePlans.map(p => p.code).join(listSep)}`
                  : '';
        return <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}><Button disabled={!!closeBlocker || wsLocked} title={closeBlocker || (wsLocked ? uiText('正在保存，请稍候') : undefined)} onClick={() => { closeRevisionRef.current = maxLiveRev(); setCloseFailed(false); setClosing(true); }}>{uiText("按实际完工结案")}</Button>{closeBlocker ? <span className="mist-note">{closeBlocker}</span> : tolerance.departed > 0 ? <span className="mist-note">{ui`以已离港 ${q(tolerance.departed)} ${displayUnit} 结案`.replace(/\s{2,}/g, ' ').trim()}</span> : null}</div>;
      })()}
      {(onCloseLine || (closing && (closeBusy || closeFailed))) && <LineCloseDialog open={closing} line={line} status={tolerance} canSubmit={Boolean(onCloseLine)} onClose={() => { if (closeBusyRef.current) return; closeRevisionRef.current = undefined; setCloseFailed(false); setClosing(false); }} onSubmit={async reason => {
        if (!onCloseLine) throw new Error('当前账号无条目结案权限');
        const epoch = opEpochRef.current;
        closeBusyRef.current = true;
        setCloseBusy(true);
        setCloseFailed(false);
        try {
          return await onCloseLine(reason, closeRevisionRef.current);
        } catch (error) {
          if (mountedRef.current && opEpochRef.current === epoch) {
            if (isRevisionConflictError(error)) {
              const refreshed = maxLiveRev();
              if (refreshed !== undefined) closeRevisionRef.current = refreshed;
            }
            setCloseFailed(true);
          }
          throw error;
        } finally {
          if (opEpochRef.current === epoch) {
            closeBusyRef.current = false;
            if (mountedRef.current) setCloseBusy(false);
          }
        }
      }} />}
    </DetailBlock>
  </div>;
}
