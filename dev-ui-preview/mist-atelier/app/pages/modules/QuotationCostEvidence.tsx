import { uiText, ui, uiUnit } from '../../../../../services/interfaceLanguage';
/** Explicit human-selected reference. Never transfers a historical price or cost into inputs. */
import React from "react";
import {
  Banner,
  Button,
  CardHeader,
  Checkbox,
  Field,
  KeyValue,
  Mono,
  Select,
  TextArea,
} from "../../../../../components/mist";
import type { MistState } from "../../../../../server/src/shared/mistWorkspace";
import type {
  MarketQuotation,
  MarketQuoteLine,
} from "../../../../../server/src/shared/mistMarket";
import {
  quotationHistorySource,
  QUOTE_HISTORY_EVIDENCE_VERSION,
  type QuoteHistoryReference,
  type QuoteHistoryEvidence,
} from "../../../../../server/src/shared/mistQuotationHistoryEvidence";
import {
  quotationHistoryRows,
  quotationHistoryFacts,
} from "./QuotationHistory";
import { useNav } from "../../nav";
import { useOptionalMistSession } from "../../runtime/auth";
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from "../../runtime/riskPrivacy";
import { hiddenSideContactData } from "../ConfirmationEmailPicker";
import { View } from "../../../../../types";
export function FrozenHistoryEvidence({
  evidence,
  preview = false,
  costHidden = false,
  state: stateProp,
}: {
  evidence: QuoteHistoryEvidence;
  preview?: boolean;
  costHidden?: boolean;
  state?: MistState | null;
}) {
  const { go } = useNav(),
    session = useOptionalMistSession(),
    state = stateProp,
    canReadCustomers = !session || session.hasPermission("relations:read"),
    canReadSuppliers = !session || session.hasPermission("suppliers:read"),
    canOpenQuotations = !session || !session.canAccessView || session.canAccessView(View.Quotations),
    hiddenNames = state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : [],
    maskText = (raw?: string) => (raw && hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : (raw || "")),
    s = evidence.source;
  return (
    <div className="mist-col">
      <Banner
        title={
          uiText(preview
            ? "待核对来源事实 · 尚未保存"
            : "人工确认的历史依据 · 冻结时事实")
        }
      >
        {evidence.version}
        {uiText(preview
          ? "；以下为当前读取的来源事实，需人工核对后才能冻结；不是成交或履约结论。客户名称来自当前档案。"
          : "；历史报价不等于成交或履约，采用理由不构成价格审批。客户名称为冻结时档案名称，不追溯推定原始名称。")}
      </Banner>
      <Mono>
        {s.quoteCode} · V{s.revision} · {s.line.style}
      </Mono>
      <KeyValue
        items={[
          { label: "准确来源", value: s.quotationId + " / " + s.lineId },
          {
            label: "客户 / 当时主线状态",
            value:
              (canReadCustomers
                ? s.customerNameAtCapture
                : s.customerNameAtCapture
                  ? uiText("已隐藏")
                  : "") +
              " / " +
              s.status,
          },
          {
            label: "历史原价 / 数量",
            value:
              s.line.price +
              " " +
              s.currency +
              "/" +
              uiUnit(s.line.unit) +
              " · " +
              s.line.qty +
              " " +
              uiUnit(s.line.unit),
          },
          {
            label: "历史规格 / 来源版本",
            value:
              (maskText(s.line.specification) || uiText("未记录")) +
              " / " +
              (s.line.sourceVersionId || uiText("未记录")),
          },
          {
            label: "历史贸易 / 付款条件",
            value: maskText(s.deliveryTerms) + " / " + maskText(s.paymentTerms),
          },
          {
            label: "历史季节 / 有效期",
            value: s.season + " / " + s.validUntil,
          },
          {
            label: "交付登记 / 客户响应依据",
            value:
              (maskText(s.deliveryEvidence) || uiText("未记录")) +
              " / " +
              (maskText(s.responseEvidence) || uiText("未记录")),
          },
          {
            label: "当时适用核算",
            value: s.costing
              ? costHidden
                ? uiText("已隐藏")
                : s.costing.id +
                  " / " +
                  s.costing.modelVersion +
                  "；" +
                  uiText("参考成本") +
                  " " +
                  s.costing.cost +
                  "；" +
                  maskText(s.costing.basis)
              : uiText("未记录适用专业核算，不推定成本"),
          },
          {
            label: "当时反馈及更正后事实",
            value: s.feedback.length
              ? s.feedback
                  .map(
                    (f) =>
                      f.id +
                      " · " +
                      f.input.kind +
                      " · " +
                      f.input.receivedOn +
                      " · " +
                      maskText(f.input.evidence) +
                      "；" +
                      f.input.reasonOrigin +
                      " / " +
                      f.input.reasons.join("、") +
                      "；" +
                      uiText("客户要求") +
                      " " +
                      maskText(f.input.requestedTerms) +
                      "；" +
                      uiText("条目条件") +
                      " " +
                      maskText(JSON.stringify(f.input.lines)) +
                      "；" +
                      uiText("更正原记录") +
                      " " +
                      (f.input.correctionOfId || uiText("无")),
                  )
                  .join("；")
              : uiText("未记录结构化反馈，不推断原因"),
          },
          { label: "采用理由与差异处理", value: maskText(evidence.reason) },
        ]}
      />
      {!preview && canOpenQuotations && (
        <div className="mist-row">
          <Button onClick={() => go("quotations", s.quotationId)}>{uiText("查看历史原报价")}</Button>
          <Button
            onClick={() =>
              go("quotations", s.quotationId, { section: "feedback" })
            }
          >{uiText("查看原反馈历史")}</Button>
        </div>
      )}
      {!preview && (
        <span className="mist-note">{uiText("回看入口显示来源的当前事实；来源后来变化不改写这里的冻结证据。完整原文随本核算导出。")}</span>
      )}
    </div>
  );
}
export function QuotationHistoryEvidencePicker({
  state,
  quote,
  line,
  value,
  onChange,
  disabled,
  costHidden = false,
}: {
  state: MistState;
  quote: MarketQuotation;
  line: MarketQuoteLine;
  value: QuoteHistoryReference | undefined;
  onChange: (value: QuoteHistoryReference | undefined) => void;
  disabled: boolean;
  costHidden?: boolean;
}) {
  const session = useOptionalMistSession();
  const canReadCustomers = !session || session.hasPermission("relations:read");
  const canReadSuppliers = !session || session.hasPermission("suppliers:read");
  const hiddenNames = collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms);
  const rows = quotationHistoryRows(state, quote, line, {
    source: "all",
    customer: "all",
    base: "same",
    query: "",
  }, canReadCustomers, canReadSuppliers);
  const selected = rows.find(
    (r) => r.quote.id === value?.quotationId && r.line.id === value.lineId,
  );
  const stale =
    !!value &&
    (!selected ||
      value.expectedSource !==
        JSON.stringify(
          quotationHistorySource(state, selected.quote, selected.line),
        ));
  return (
    <div className="mist-col">
      <CardHeader title={uiText("历史报价参考")} />
      <Field label={uiText("本次历史依据")}>
        <Select
          aria-label={uiText("本次历史依据")}
          disabled={disabled}
          value={selected?.key || (value ? "missing" : "")}
          options={[
            { value: "", label: "不采用历史依据" },
            ...(value && !selected
              ? [{ value: "missing", label: "原选条目已不可用，请重新选择" }]
              : []),
            ...rows.map((r) => ({
              value: r.key,
              label:
                r.quote.code +
                " · " +
                (canReadCustomers
                  ? (state.customers.find((c) => c.id === r.quote.customerId)
                      ?.name || "未记录客户")
                  : uiText("已隐藏")) +
                " · " +
                r.line.style +
                " · " +
                r.line.price +
                " " +
                r.quote.currency +
                "/" +
                r.line.unit,
            })),
          ]}
          onChange={(e) => {
            const r = rows.find((x) => x.key === e.target.value);
            onChange(
              r
                ? {
                    quotationId: r.quote.id,
                    lineId: r.line.id,
                    expectedSource: JSON.stringify(
                      quotationHistorySource(state, r.quote, r.line),
                    ),
                    reason: "",
                    confirmed: false,
                  }
                : undefined,
            );
          }}
        />
      </Field>
      {stale && (
        <Banner tone="warn" title={uiText("原历史依据已变化")}>{uiText("请重新选择并核对，不能继续沿用旧确认。")}</Banner>
      )}
      {selected && value && (
        <>
          <KeyValue
            items={quotationHistoryFacts(state, quote, line, selected, { canReadCustomers, hiddenNames }).map(
              (f) => ({
                label: f.label,
                value:
                  "本次：" +
                  f.current +
                  "；历史：" +
                  f.historical +
                  "；核对：" +
                  f.result,
              }),
            )}
          />
          <span className="mist-note">{uiText("主线状态：")}{selected.quote.status}{uiText("；历史价格只作原始事实，不自动填入拟报价或成本。")}</span>
          <FrozenHistoryEvidence
            preview
            state={state}
            costHidden={costHidden}
            evidence={{
              version: QUOTE_HISTORY_EVIDENCE_VERSION,
              source: quotationHistorySource(
                state,
                selected.quote,
                selected.line,
              ),
              reason: value.reason || "尚未填写",
            }}
          />
          <Field
            label={uiText("采用理由与差异处理")}
            required
            hint={uiText("说明本次为什么参考、哪些条件不同或未知，以及如何人工处理；不把已发送当成交样本。")}
          >
            <TextArea
              aria-label={uiText("采用理由与差异处理")}
              disabled={disabled}
              value={value.reason}
              onChange={(e) =>
                onChange({ ...value, reason: e.target.value, confirmed: false })
              }
            />
          </Field>
          <Checkbox
            label={uiText("我已人工核对历史条件及未知项，确认仅作为本次依据")}
            disabled={disabled || stale}
            checked={value.confirmed}
            onChange={(confirmed) => onChange({ ...value, confirmed })}
          />
        </>
      )}
    </div>
  );
}
