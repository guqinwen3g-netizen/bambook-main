import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import {View} from '../../../../../types';
/** T3 -> read-only condition comparison. Never writes quotes, prices, feedback or orders. */
import React from "react";
import { ArrowLeft, Download } from "lucide-react";
import {
  Banner,
  Button,
  Card,
  CardHeader,
  DataTable,
  EmptyState,
  Facts,
  MistPage,
  Mono,
  ObjectCell,
  PageHeader,
  Pill,
  SearchField,
  Select,
  Toolbar,
  type Column,
} from "../../../../../components/mist";
import { useMistWorkspace } from "../../runtime/workspace";
import { useMistSession } from "../../runtime/auth";
import { useNav } from "../../nav";
import { useRouteScope } from "./useRouteDraft";
import { downloadModuleCsv } from "./ModuleWorkbench";
import { quotationStageLabel } from "./QuotationsPage";
import { businessWhen } from './pageKit';
import { FailureNotice } from '../../runtime/FailureNotice';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
import {
  QUOTE_FEEDBACK_KINDS,
  QUOTE_FEEDBACK_REASONS,
} from "../../../../../server/src/shared/mistQuotationFeedback";
import type {
  MarketQuotation,
  MarketQuoteLine,
} from "../../../../../server/src/shared/mistMarket";
import {
  quotationHistoryRows,
  quotationHistoryFacts,
  historyBase,
  historyCost,
  historyExport,
  currentHistoryFeedback,
  type HistoryRow,
  type HistoryFact,
  type HistoryFilter,
} from "./QuotationHistory";
const initial = (): HistoryFilter => ({
  source: "same",
  customer: "same",
  base: "same",
  query: "",
});
export function QuotationHistoryPage() {
  const locale = useInterfaceLanguage();
  const w = useMistWorkspace(),
    session = useMistSession(),
    { route, go } = useNav(),
    scope = useRouteScope();
  const scopeKey = `${session.sessionKey ?? ''}\0${session.user?.id ?? ''}\0${w.workspace?.id ?? ''}`;
  const [filter, setFilter] = React.useState(initial),
    [picked, setPicked] = React.useState(""),
    [failure, setFailure] = React.useState("");
  const prevQuoteScopeRef = React.useRef(scopeKey);
  React.useEffect(() => {
    setPicked("");
    setFailure("");
  }, [route.id, route.section]);
  React.useEffect(() => {
    if (prevQuoteScopeRef.current === scopeKey) return;
    prevQuoteScopeRef.current = scopeKey;
    setFilter(initial);
    setPicked("");
    setFailure("");
  }, [scopeKey]);
  const q = w.state?.market.quotations.find((x) => x.id === route.id),
    line = q?.lines.find(
      (x) => x.id === route.section?.slice("compare:".length),
    );
  const allowed = session.canAccessView(View.Quotations);
  const canReadCost =
    session.hasPermission("pricing:read") ||
    session.hasPermission("reports:admin") ||
    session.hasPermission("quotations:approve") ||
    session.hasPermission("sensitive:cost");
  const canReadCustomers = session.hasPermission("relations:read");
  const canReadSuppliers = session.hasPermission("suppliers:read");
  const hiddenNames = React.useMemo(
    () => (w.state ? collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskText = (raw?: string) => (raw ? replaceHiddenCounterpartyNames(raw, hiddenNames) : "");
  const effectiveFilter = canReadCustomers ? filter : { ...filter, customer: "all" as const };
  React.useEffect(() => {
    if (!canReadCustomers && filter.customer !== "all") {
      setFilter((prev) => (prev.customer === "all" ? prev : { ...prev, customer: "all" }));
    }
  }, [canReadCustomers, filter.customer]);
  const rows =
      allowed && w.state && q && line
        ? quotationHistoryRows(w.state, q, line, effectiveFilter, canReadCustomers, canReadSuppliers)
        : [],
    current = rows.find((x) => x.key === picked);
  const name = (id: string) =>
    canReadCustomers
      ? (w.state?.customers.find((x) => x.id === id)?.name || uiText("客户身份不可见"))
      : uiText("已隐藏");
  const back = () => {
    if (scope.isCurrent()) go("quotations", q?.id || route.id, { detail: "full" });
  };
  const select = (key: keyof HistoryFilter, value: string) => {
    setPicked("");
    setFilter((f) => ({ ...f, [key]: value }));
  };
  const retry = async () => {
    setFailure("");
    try {
      await w.refresh();
    } catch (e) {
      if (scope.isCurrent())
        setFailure(e instanceof Error ? e.message : uiText("读取失败"));
    }
  };
  if (!allowed)
    return (
      <MistPage>
        <PageHeader title={uiText("历史报价条件对照")} />
        <Banner title={uiText("没有报价读取权限")}>{uiText("不展示本公司历史，不扩大授权范围。")}</Banner>
      </MistPage>
    );
  if (w.loading && !q)
    return (
      <MistPage>
        <PageHeader title={uiText("历史报价条件对照")} />
        <EmptyState title={uiText("正在读取准确报价")} />
      </MistPage>
    );
  if (!q || !line)
    return (
      <MistPage>
        <PageHeader title={uiText("历史报价条件对照")} />
        {w.error && (
          <FailureNotice title={uiText("读取未完成")} detail={w.error} retry={() => void retry()} retryLabel="重试读取" />
        )}
        <EmptyState
          title={uiText(w.state ? "未找到指定报价条目" : "报价资料未读取")}
          action={<Button onClick={back}>{uiText("返回报价")}</Button>}
        />
        {failure && (
          <FailureNotice title={uiText("读取失败")} detail={failure} />
        )}
      </MistPage>
    );
  const facts =
    current && w.state ? quotationHistoryFacts(w.state, q, line, current, { canReadCustomers, hiddenNames }) : [];
  const columns: Column<HistoryRow>[] = [
    {
      key: "quote",
      header: "报价版本 / 客户",
      width: "minmax(180px,1fr)",
      render: (r) => (
        <ObjectCell
          name={<Mono>{r.quote.code}</Mono>}
          meta={name(r.quote.customerId)}
        />
      ),
    },
    {
      key: "item",
      header: "准确条目",
      hideOnMobile: true,
      render: (r) => (
        <ObjectCell
          name={maskText(r.line.name)}
          meta={maskText(r.line.style) + " · " + maskText(r.line.specification)}
        />
      ),
    },
    {
      key: "price",
      header: "原报价单价",
      align: "right",
      width: "145px",
      render: (r) => (
        <span className="mist-col">
          <span>
            {r.line.price} {r.quote.currency}
          </span>
          <small className="mist-note">
            /{r.line.unit ? uiUnit(r.line.unit) : uiText("单位未记录")} · {r.line.qty} {uiUnit(r.line.unit)}
          </small>
        </span>
      ),
    },
    {
      key: "status",
      header: "主线状态",
      width: "115px",
      render: (r) => <Pill>{uiText(quotationStageLabel(r.quote))}</Pill>,
    },
  ];
  const comparisonColumns: Column<HistoryFact>[] = [
    { key: "label", header: "条件", width: "120px", render: (r) => uiText(r.label) },
    { key: "current", header: "本次", render: (r) => <span>{uiText("本次：")}{r.current}</span> },
    { key: "historical", header: "历史", render: (r) => <span className="mist-col"><span>{uiText("历史：")}{r.historical}</span><small className="mist-note">{uiText("核对：")}{uiText(r.result)}</small></span> },
    {
      key: "result",
      header: "核对",
      width: "90px",
      hideOnMobile: true,
      render: (r) => (
        <Pill tone={r.result === "一致" ? "neutral" : "warn"}>{uiText(r.result)}</Pill>
      ),
    },
  ];
  const evidence = (
    quote: MarketQuotation,
    l: MarketQuoteLine,
    title: string,
  ) => {
    const costHidden =
      !canReadCost ||
      Boolean((quote as { costMasked?: boolean }).costMasked) ||
      Boolean((l as { costMasked?: boolean }).costMasked);
    const profitHidden = !session.hasPermission("sensitive:profit");
    const c = costHidden ? undefined : historyCost(quote, l),
      feedback = currentHistoryFeedback(quote, l),
      order = w.state?.orders.find((x) => x.id === quote.convertedOrderId);
    return (
      <Card>
        <CardHeader title={uiText(title)} sub={`${quote.code} · ${maskText(l.name)}`} preserveSub />
        <div className="mist-card-body mist-col">
          <Facts
            items={[
              { label: "创建时间（非交付时间）", value: businessWhen(quote.createdAt) },
              {
                label: "原报价单价",
                value: l.price + " " + quote.currency + "/" + uiUnit(l.unit),
              },
              { label: "客户", value: name(quote.customerId) },
              { label: "主线状态", value: uiText(quotationStageLabel(quote)) },
            ]}
          />
          {quote.deliveryEvidence && (
            <p className="mist-note">{uiText("交付登记：")}{maskText(quote.deliveryEvidence)}</p>
          )}
          {quote.responseEvidence && (
            <p className="mist-note">{uiText("主线答复依据：")}{maskText(quote.responseEvidence)}</p>
          )}
          {costHidden ? (
            <Banner title={uiText("适用专业核算依据")}>{uiText("已隐藏")}</Banner>
          ) : (
            <Banner title={uiText(c ? "适用专业核算依据" : "未记录适用专业核算")}>
              {c ? (
                <>
                  <Mono>{c.id}</Mono>
                  <p>
                    {c.modelVersion}{uiText(" · 参考成本 ")}{c.result.cost} {c.input.currency}
                    /{uiUnit(c.input.unit)}
                  </p>
                  <p>{maskText(c.input.basis)}</p>
                  <p>{uiText("来源日期 ")}{c.input.sourceDate}{uiText(" · 来源有效期")}{uiText(" ")}
                    {c.input.sourceValidUntil || uiText("未记录")} · {maskText(c.input.sourceTerms)}
                  </p>
                  <p>{uiText("策略：")}{profitHidden ? uiText("已隐藏") : maskText(c.input.strategyBasis)}</p>
                </>
              ) : (
                uiText("仅保留报价条目原成本字段，不将其当作已核实实际成本，也不把失效旧快照接到新行。")
              )}
            </Banner>
          )}
          <div className="mist-row mist-module-actions">
            <Button onClick={() => go("quotations", quote.id, { detail: "full" })}>{uiText("查看准确报价")}</Button>
            <Button
              onClick={() =>
                go("quotations", quote.id, { section: "costing:" + l.id })
              }
            >{uiText("查看条目核算")}</Button>
            <Button
              onClick={() =>
                go("quotations", quote.id, { section: "feedback" })
              }
            >{uiText("查看反馈及更正历史")}</Button>
            {quote.convertedOrderId && (!session.canAccessView || session.canAccessView(View.Orders)) && (
              <Button
                disabled={!order}
                onClick={() => go("orders/detail", quote.convertedOrderId!)}
              >{uiText("查看来源订单")}</Button>
            )}
          </div>
          {quote.convertedOrderId && !order && (
            <Banner tone="warn" title={uiText("来源订单不可见")}>{uiText("保留转单 ID，不猜其他订单；转单本身不证明已履约或实际利润。")}</Banner>
          )}
          <span className="mist-note">{uiText("当前有效反馈 ")}{feedback.length}{uiText(" ")}{uiText("条；被更正原文仍在完整历史中，不重复作为现行结论。")}</span>
          {feedback.map((f) => (
            <div className="mist-col" key={f.id}>
              <Mono>{f.id}</Mono>
              <span>
                {uiText(QUOTE_FEEDBACK_KINDS[f.input.kind])} · {f.input.receivedOn}
              </span>
              <span>
                {uiText(f.input.reasonOrigin === "customer"
                  ? "客户明确说明"
                  : f.input.reasonOrigin === "business"
                    ? "业务判断"
                    : "未说明 / 未知")}
                {locale === "en-US" ? ": " : "："}
                {f.input.reasons
                  .map((x) => uiText(QUOTE_FEEDBACK_REASONS[x]))
                  .join(locale === "en-US" ? ", " : "、")}
              </span>
              <p>{maskText(f.input.evidence)}</p>
              <p className="mist-note">{maskText(f.input.reasonDetail)}</p>
              {f.input.lines
                .filter((x) => x.lineId === l.id)
                .map((x) => {
                  const sep = locale === "en-US" ? "; " : "；";
                  const colonGap = locale === "en-US" ? " " : "";
                  const unit = uiUnit(l.unit);
                  const proposedPrice = x.price
                    ? `${x.price} ${quote.currency}${unit ? `/${unit}` : ""}`
                    : uiText("未提出单价");
                  const proposedQty = x.quantity
                    ? unit
                      ? `${x.quantity} ${unit}`
                      : x.quantity
                    : uiText("未提出数量");
                  const conditions = x.conditions ? maskText(x.conditions) : uiText("条目条件未说明");
                  return (
                    <p key={x.lineId}>
                      {uiText("客户提出：")}
                      {colonGap}
                      {proposedPrice}
                      {sep}
                      {proposedQty}
                      {sep}
                      {conditions}
                    </p>
                  );
                })}
              {f.input.requestedTerms && (
                <p>{uiText("整体条件：")}{locale === "en-US" ? " " : ""}{maskText(f.input.requestedTerms)}</p>
              )}
            </div>
          ))}
        </div>
      </Card>
    );
  };
  return (
    <MistPage>
      <Button icon={ArrowLeft} onClick={back}>{uiText("返回本次报价")}</Button>
      <PageHeader
        eyebrow={`${q.code} · ${maskText(line.style)}`}
        title={uiText("历史报价条件对照")}
        actions={
          <Button
            icon={Download}
            disabled={!current || w.loading || !!w.error}
            onClick={() => {
              if (current && w.state && scope.isCurrent())
                downloadModuleCsv(
                  uiText("历史报价条件对照.csv"),
                  [uiText("字段"), uiText("本次"), uiText("历史"), uiText("核对结果 / 边界")],
                  historyExport(w.state, q, line, current, { includeCost: canReadCost, canReadCustomers, canReadSuppliers }),
                );
            }}
          >{uiText("导出当前对照")}</Button>
        }
      />
      <Banner title={uiText("人工证据对照，不是推荐报价")}>{uiText("标识相同不代表规格与商业条件相同；税费、MOQ、交期请按原始依据核对。")}</Banner>
      {w.error && (
        <FailureNotice title={uiText("历史读取未完成")} detail={w.error} retry={() => void retry()} retryLabel="重试读取" />
      )}
      {failure && (
        <FailureNotice title={uiText("读取失败")} detail={failure} />
      )}
      <Card>
        <CardHeader title={uiText("本次准确条目")} sub={name(q.customerId)} preserveSub />
        <div className="mist-card-body">
          <Facts
            items={[
              { label: "条目", value: maskText(line.name) + " · " + maskText(line.style) },
              { label: "规格", value: maskText(line.specification) || uiText("未记录") },
              { label: "数量 / 单位", value: line.qty + " " + uiUnit(line.unit) },
              {
                label: "原报价单价",
                value: line.price + " " + q.currency + "/" + uiUnit(line.unit),
              },
            ]}
          />
        </div>
      </Card>
      <Toolbar>
        <SearchField
          value={filter.query}
          onChange={(value) => select("query", value)}
          placeholder={uiText("搜索报价、客户、款号、规格或条件")}
        />
        <Select
          aria-label={uiText("历史来源范围")}
          value={filter.source}
          onChange={(e) => select("source", e.target.value)}
          options={[
            { value: "same", label: "同来源标识" },
            { value: "all", label: "全部来源（人工核对）" },
          ]}
        />
        {canReadCustomers && (
          <Select
            aria-label={uiText("历史客户范围")}
            value={filter.customer}
            onChange={(e) => select("customer", e.target.value)}
            options={[
              { value: "same", label: "同客户" },
              { value: "all", label: "本公司全部客户" },
            ]}
          />
        )}
        <Select
          aria-label={uiText("币种单位范围")}
          value={filter.base}
          onChange={(e) => select("base", e.target.value)}
          options={[
            { value: "same", label: "同币种同单位" },
            { value: "all", label: "全部币种单位（不换算）" },
          ]}
        />
      </Toolbar>
      <Card>
        <DataTable
          ariaLabel={uiText("历史报价条目")}
          rows={rows}
          columns={columns}
          rowKey={(r) => r.key}
          selectedKey={current?.key}
          onRowClick={(r) => setPicked(r.key)}
          loading={w.loading}
          empty={
            <EmptyState
              title={uiText("没有符合条件的已对客历史")}
              description={uiText("可明确扩大检索范围；空记录不代表零价格或客户不接受。")}
              action={
                <Button
                  onClick={() => {
                    setPicked("");
                    setFilter(initial());
                  }}
                >{uiText("重置筛选")}</Button>
              }
            />
          }
          footer={
            <span>
              {rows.length}{uiText(" 条 · 保留各准确版本，不合并为独立成交样本；按创建时间排列，不是相似度排名。")}</span>
          }
        />
      </Card>
      {picked && !current && (
        <Banner tone="warn" title={uiText("所选历史已不在当前读取范围")}>{uiText("未自动选择其他报价，请重新核对准确记录。")}</Banner>
      )}
      {current ? (
        <>
          <Card>
            <CardHeader
              title={uiText("条件逐项对照")}
              sub={uiText(q.code + " ↔ " + current.quote.code)}
            />
            <div className="mist-card-body">
              <Banner
                tone="warn"
                title={
                  uiText(historyBase(q, line, current.quote, current.line)
                    ? "同币种同单位只是比较基础"
                    : "币种、单位或数字依据不具备直接比较基础")
                }
              >{uiText("原文一致不等于完整专业可比；缺字段标为待核对，不猜语义等价。不同币种 / 单位只展示原数值，不计算价差。")}</Banner>
            </div>
            <DataTable
              ariaLabel={uiText("报价条件对照")}
              rows={facts}
              columns={comparisonColumns}
              rowKey={(r) => r.label}
            />
          </Card>
          <section className="mist-grid">
            <div className="mist-col-6">{evidence(q, line, "本次依据")}</div>
            <div className="mist-col-6">
              {evidence(current.quote, current.line, "历史依据")}
            </div>
          </section>
        </>
      ) : (
        <EmptyState
          title={uiText("选择一条历史进行对照")}
          description={uiText("不会自动选最低价，也不把历史接受或客户还价当作本次可成交价格。")}
        />
      )}
    </MistPage>
  );
}
