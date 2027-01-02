import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
/** BB-ORD-4：变更草稿的影响清单——按条目列出受影响的采购、生产分支、出运批次与发票，可点开到原模块核对。只读。 */
import React from 'react';
import { Banner, Button, Mono, Pill } from '../../../../components/mist';
import type { MistOrder, MistState } from '../../../../server/src/shared/mistWorkspace';
import { impactStateLabel, orderChangeImpact } from '../../../../server/src/shared/mistOrderChangeImpact';
import type { OrderGovernanceLine } from '../../../../server/src/shared/mistOrderGovernance';
import { formatOrderQuantity as q } from './orderAmounts';
import { useOptionalMistSession } from '../runtime/auth';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { View } from '../../../../types';

type Go = (view: string, id?: string, target?: Record<string, string | undefined>) => void;

export function OrderChangeImpactList({ state, order, lines, go, note, due, guideKey }: { state: MistState; order: MistOrder; lines: OrderGovernanceLine[]; go: Go; note?: string; /** 拟议交期；与当前交期不同时提示交期核对 */ due?: string; guideKey?: string }) {
  const locale = useInterfaceLanguage();
  const session = useOptionalMistSession();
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
  const canOpenView = (view: View) => !session?.canAccessView || session.canAccessView(view);
  const sep = locale === 'en-US' ? '; ' : '；';
  const impact = orderChangeImpact(state, order, lines);
  if (!impact.hasFacts) return null;
  // 与 createOrderChangeTasks 一致：数量 / 分码变化通知采购与生产（减量低于已排出运与活跃计划合计时通知出运计划）；交期变化通知未关闭的采购、生产、未离港出运与活跃出运计划。
  const qtyChanged = impact.lines.some(line => line.removed || line.added || line.before !== line.after), dueChanged = !!due && due !== order.due;
  const defaultNote = [
    qtyChanged && uiText('新数量生效后，给受影响的采购、生产各生成一条核对待办（低于已排出运与活跃计划合计时通知活跃出运计划）'),
    dueChanged && ui`交期 ${order.due} → ${due} 生效后，给该单未关闭的采购、生产、未离港出运与活跃出运计划各生成一条核对待办`,
  ].filter(Boolean).join(sep) || uiText('审批通过后给下列相关记录生成核对待办');
  const shown = impact.lines.filter(line => line.purchases.length || line.productions.length || line.shipments.length || line.shippingPlans.length);
  const link = (view: View, label: React.ReactNode, onClick: () => void) => canOpenView(view)
    ? <Button size="sm" variant="quiet" onClick={onClick}>{uiText(label)}</Button>
    : <Pill tone="neutral">{uiText(label)}</Pill>;
  return <section className="mist-col" style={{ gap: 8 }} aria-label={uiText("影响清单")} data-change-impact data-ai-guide={guideKey} data-ai-guide-label={guideKey ? uiText("影响清单") : undefined}>
    <b className="mist-h3">{uiText("影响清单")}</b>
    <span className="mist-note">{maskText(note) || `${defaultNote}${sep}${uiText('不会自动改采购、生产或出运数据。')}`}</span>
    {shown.map(line => {
      const unitLabel = uiUnit(line.unit);
      const unitSuffix = unitLabel ? ` ${unitLabel}` : '';
      return <div key={line.lineId} className="mist-col" style={{ gap: 4 }} data-impact-line={line.lineId}>
        <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <b>{maskText(line.label)}</b>
          <span className="mist-muted">{line.removed ? uiText('拟删除') : line.before !== null && line.before === line.after ? `${q(line.before)}${unitSuffix} · ${uiText('数量不变')}` : `${line.before === null ? uiText('新增') : q(line.before)} → ${line.after === null ? '—' : q(line.after)}${unitSuffix}`}</span>
          <span className="mist-spacer" />
          <Pill tone="neutral">{ui`下限 ${`${q(line.floor)}${unitSuffix}`}（已完工 ${q(line.completed)} · 已排出运 ${q(line.shipped)}）`}</Pill>
        </div>
        {line.warning && <Banner variant="notice" tone="warn" title={uiText("需同步调整生产分配")}>{maskText(line.warning)}</Banner>}
        <div className="mist-row" style={{ gap: 4, flexWrap: 'wrap' }}>
          {line.purchases.map(p => <React.Fragment key={p.id}>{link(View.Procurement, <>{uiText("采购 ")}<Mono>{p.code}</Mono> · {impactStateLabel(p.state)} · {q(p.quantity)} {uiText(p.unit)}</>, () => go('procurement', p.id, { orderLineId: line.lineId }))}</React.Fragment>)}
          {line.productions.map(p => <React.Fragment key={p.id}>{link(View.ProductionBoard, <>{uiText("生产 ")}<Mono>{p.code}</Mono> · {canReadSuppliers ? p.factory : uiText('已隐藏')} · {impactStateLabel(p.col)}{uiText(" · 分配 ")}{q(p.qty)}{uiText(" · 已完工 ")}{q(p.completed)}</>, () => go('production-board', undefined, { productionId: p.id, orderLineId: line.lineId }))}</React.Fragment>)}
          {line.shipments.map(s => <React.Fragment key={s.id}>{link(View.Shipments, <>{uiText("出运 ")}<Mono>{s.code}</Mono> · {impactStateLabel(s.state)} · {q(s.quantity)} {uiText(line.unit)}</>, () => go('shipments', s.id))}</React.Fragment>)}
          {line.shippingPlans.map(p => <React.Fragment key={p.id}>{link(View.Shipments, <>{uiText("出运计划 ")}<Mono>{p.code}</Mono> · {impactStateLabel(p.state)}{p.targetDate ? ` · ${p.targetDate}` : ''} · {q(p.quantity)} {uiText(line.unit)}</>, () => go('shipments', undefined, { section: 'plans', customerId: order.customerId, orderLineId: line.lineId }))}</React.Fragment>)}
        </div>
      </div>;
    })}
    {impact.invoices.length > 0 && <div className="mist-row" style={{ gap: 4, flexWrap: 'wrap' }} data-impact-invoices><b>{uiText("发票")}</b>{impact.invoices.map(i => <React.Fragment key={i.id}>{link(View.Invoices, <>{uiText("发票 ")}<Mono>{i.code}</Mono> · {uiText(i.voided ? '已作废' : '有效')} · {i.amount} {i.currency}{uiText(" · 未收 ")}{i.open}</>, () => go('invoices', i.id))}</React.Fragment>)}</div>}
  </section>;
}
