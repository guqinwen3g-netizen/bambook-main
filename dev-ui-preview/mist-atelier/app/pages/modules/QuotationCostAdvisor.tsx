import { interfaceLocale } from '../../../../../services/interfaceLanguage';
import { uiText, ui } from '../../../../../services/interfaceLanguage';
/** AI reviews evidence; adoption edits only the manual strategy draft, never a business command. */
import { stableJson } from "../../../../../server/src/shared/stableJson";
import React from "react";
import {
  Banner,
  Button,
  Checkbox,
  Facts,
  FormSection,
} from "../../../../../components/mist";
import { XiaozhuLink } from "./XiaozhuLink";
import { getAuthHeaders } from "../../../../../services/authHeaders";
import {
  calculateQuoteCosting,
  quoteCostTarget,
  type QuoteCostInput,
} from "../../../../../server/src/shared/mistQuotationCosting";
import {
  parseQuoteCostAdvice,
  QUOTE_COST_ADVISOR_POLICY,
  type QuoteCostAdvisorResponse,
} from "../../../../../server/src/shared/mistQuoteCostAdvisor";
import type { QuoteHistoryReference } from "../../../../../server/src/shared/mistQuotationHistoryEvidence";
import { FailureNotice } from '../../runtime/FailureNotice';
import { requestMistAuthRecheck } from '../../runtime/auth';
import { withRequestDeadline } from '../../runtime/requestDeadline';

const ADVISOR_REQUEST_TIMEOUT_MS = 60_000;
const ADVISOR_STATUS_TIMEOUT_MS = 15_000;
export function QuotationCostAdvisor(p: {
  workspaceId: string;
  revision: number;
  sessionKey: string;
  quotationId: string;
  lineId: string;
  expectedTarget: string;
  input: QuoteCostInput;
  historyReference?: QuoteHistoryReference;
  permitted: boolean;
  disabled: boolean;
  onAdopt: (
    method: QuoteCostInput["method"],
    percent: string,
    reason: string,
  ) => void;
}) {
  const [consent, setConsent] = React.useState(false),
    [configured, setConfigured] = React.useState<boolean | null>(null),
    [statusError, setStatusError] = React.useState(""),
    [error, setError] = React.useState(""),
    [busy, setBusy] = React.useState(false),
    [result, setResult] = React.useState<QuoteCostAdvisorResponse | null>(null),
    [reload, setReload] = React.useState(0);
  const context = JSON.stringify([
    p.workspaceId,
    p.revision,
    p.sessionKey,
    p.quotationId,
    p.lineId,
    p.expectedTarget,
    p.input,
    p.historyReference,
    p.permitted,
    p.disabled,
  ]);
  const current = React.useRef(context);
  current.current = context;
  const controller = React.useRef<AbortController | null>(null),
    locked = React.useRef(false),
    serial = React.useRef(0);
  React.useLayoutEffect(() => {
    serial.current++;
    controller.current?.abort();
    controller.current = null;
    locked.current = false;
    setConsent(false);
    setResult(null);
    setBusy(false);
    setError("");
    return () => {
      serial.current++;
      controller.current?.abort();
    };
  }, [context]);
  React.useEffect(() => {
    let active = true;
    const c = new AbortController();
    setConfigured(null);
    setStatusError("");
    if (p.permitted && p.workspaceId) {
      void withRequestDeadline(
        c,
        ADVISOR_STATUS_TIMEOUT_MS,
        "模型状态读取超时，请重试",
        (signal) =>
          request(
            `/api/mist/workspaces/${encodeURIComponent(p.workspaceId)}/assistant/status`,
            { signal },
          ),
      )
        .then((r) => {
          if (active) {
            if (typeof r.configured !== "boolean")
              throw Error("模型状态无法核对");
            setConfigured(r.configured);
          }
        })
        .catch((e) => {
          if (active)
            setStatusError(e instanceof Error ? e.message : "模型状态读取失败");
        });
    }
    return () => {
      active = false;
      c.abort();
    };
  }, [p.workspaceId, p.sessionKey, p.permitted, reload]);
  const normalized = () =>
    calculateQuoteCosting({
      ...p.input,
      fileIds: [],
      targetPercent: p.input.targetPercent || "0",
      strategyBasis:
        p.input.strategyBasis ||
        "尚未设置人工目标，仅审阅成本来源，不代表公司政策",
      proposedPrice: p.input.proposedPrice || "0",
    });
  let valid = true;
  try {
    normalized();
  } catch {
    valid = false;
  }
  const ask = async () => {
    if (
      locked.current ||
      p.disabled ||
      !p.permitted ||
      !configured ||
      !consent ||
      !valid
    )
      return;
    const bound = context,
      seq = ++serial.current,
      c = new AbortController();
    controller.current = c;
    locked.current = true;
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const input = normalized().input;
      const locale = interfaceLocale();
      const r = await withRequestDeadline(
        c,
        ADVISOR_REQUEST_TIMEOUT_MS,
        "AI 审阅超时，请重试",
        (signal) =>
          request(
            `/api/mist/workspaces/${encodeURIComponent(p.workspaceId)}/quotation-cost-advisor`,
            {
              method: "POST",
              signal,
              headers: {
                "Content-Type": "application/json",
                "X-Bambook-Locale": locale,
              },
              body: JSON.stringify({
                locale,
                quotationId: p.quotationId,
                lineId: p.lineId,
                expectedTarget: p.expectedTarget,
                expectedRevision: p.revision,
                consent: true,
                input,
                ...(p.historyReference
                  ? { historyReference: p.historyReference }
                  : {}),
              }),
            },
          ),
      );
      if (bound !== current.current || seq !== serial.current) return;
      if (
        r.mode !== "read_only" ||
        r.policyVersion !== QUOTE_COST_ADVISOR_POLICY ||
        r.revision !== p.revision ||
        r.expectedTarget !== p.expectedTarget ||
        !Array.isArray(r.sources) ||
        r.sources.length < 1 ||
        r.sources.length > 2
      )
        throw Error("AI 来源或版本不一致，请重新审阅");
      const allowed = [
        "quote-line:" + p.quotationId + ":" + p.lineId,
        ...(p.historyReference
          ? [
              "history:" +
                p.historyReference.quotationId +
                ":" +
                p.historyReference.lineId,
            ]
          : []),
      ];
      if (
        r.sources.length !== allowed.length ||
        r.sources.map((s: any) => s.id).join("|") !== allowed.join("|") ||
        r.sources.some(
          (s: any) => !allowed.includes(s.id) || typeof s.label !== "string",
        )
      )
        throw Error("AI 来源不在本次授权范围内");
      const advice = parseQuoteCostAdvice(r.advice, allowed),
        base = calculateQuoteCosting(input).result;
      const scenario = advice.strategy
        ? calculateQuoteCosting({
            ...input,
            ...advice.strategy,
            strategyBasis: advice.strategy.reason,
          }).result
        : null;
      if (
        r.cost !== base.cost ||
        stableJson(r.scenario) !== stableJson(scenario)
      )
        throw Error("AI 计算回执不一致，请重新审阅");
      setResult({ ...r, advice });
    } catch (e) {
      if (bound === current.current && seq === serial.current)
        setError(e instanceof Error ? e.message : "AI 审阅未完成");
    } finally {
      if (bound === current.current && seq === serial.current) {
        locked.current = false;
        setBusy(false);
        controller.current = null;
      }
    }
  };
  return (
    <FormSection
      title={uiText("AI 成本与报价审阅")}
    >
      <div className="mist-col">
        {!p.permitted ? (
          <Banner title={uiText("没有报价 AI 审阅权限")}>{uiText("需要助手、报价编辑及报价成本查看权限；人工核算仍可继续。")}</Banner>
        ) : statusError ? (
          <FailureNotice title={"模型状态未读取"} detail={statusError} retry={() => setReload((x) => x + 1)} retryLabel="重试状态" />
        ) : configured === null ? (
          <Banner title={uiText("正在读取模型状态")} />
        ) : !configured ? (
          <Banner title={uiText("服务器尚未配置模型")} />
        ) : (
          <>

            <Checkbox
              label={uiText("将本行报价依据及选中历史发送给 AI 审阅")}
              data-ai-sensitive="true"
              checked={consent}
              disabled={p.disabled || busy}
              onChange={setConsent}
            />
            {!valid && (
              <Banner title={uiText("先补齐成本来源")}>{uiText("返回第一步补齐人工依据，再请求 AI；无需先填写利润目标。")}</Banner>
            )}
            <div className="mist-row" style={{ flexWrap: 'wrap' }}>
              <Button
                variant="ai"
                loading={busy}
                disabled={p.disabled || busy || !consent || !valid}
                data-ai-sensitive="true"
                onClick={() => void ask()}
              >{uiText("请求 AI 审阅")}</Button>
              <XiaozhuLink question="帮我审阅当前报价的成本依据和利润风险。" />
              {busy && (
                <Button
                  onClick={() => {
                    serial.current++;
                    controller.current?.abort();
                    locked.current = false;
                    setBusy(false);
                    setError("审阅已取消，未修改报价");
                  }}
                >{uiText("取消审阅")}</Button>
              )}
            </div>
            {error && (
              <FailureNotice
                title={"AI 审阅未完成"}
                detail={error}
                retry={!p.disabled && !busy && consent && valid ? () => void ask() : undefined}
              />
            )}
            {result && (
              <>
                <Banner tone="ai" title={uiText("待人工核对的建议")} preserveText>
                  {result.advice.summary}
                </Banner>
                <Facts
                  items={[
                    {
                      label: "公式单位成本",
                      value: result.cost + " " + quoteCostTarget(p.input).currency,
                    },
                    {
                      label: "AI 策略公式建议价",
                      value: result.scenario
                        ? result.scenario.suggestedQuotePrice +
                          " " +
                          quoteCostTarget(p.input).currency
                        : "依据不足，未给策略",
                    },
                  ]}
                />
                <Banner title={uiText("风险与待补资料")}>
                  {result.advice.risks.map((r, i) => (
                    <React.Fragment key={"r" + i}>{uiText("风险：")}{r}
                      <br />
                    </React.Fragment>
                  ))}
                  {result.advice.questions.map((r, i) => (
                    <React.Fragment key={"q" + i}>{uiText("待补：")}{r}
                      <br />
                    </React.Fragment>
                  ))}
                  {!result.advice.risks.length &&
                    !result.advice.questions.length &&
                    uiText("未列出风险或待补项。")}
                </Banner>
                <Banner title={uiText("本次实际资料范围")}>
                  {result.sources.map((s) => (
                    <React.Fragment key={s.id}>
                      {uiText(s.label)}
                      <br />
                    </React.Fragment>
                  ))}
                </Banner>
                {result.advice.strategy && (
                  <Banner
                    title={uiText("人工决定是否采纳策略")}
                    actions={
                      <Button
                        disabled={p.disabled || busy}
                        onClick={() => {
                          const s = result.advice.strategy!;
                          const labelById = new Map(
                            result.sources.map((src) => [src.id, src.label]),
                          );
                          const readableRefs = result.advice.evidenceIds
                            .map((eid) => labelById.get(eid))
                            .filter((label): label is string => Boolean(label));
                          const refSuffix = readableRefs.length
                            ? "；参考 " + readableRefs.join("、")
                            : "";
                          p.onAdopt(
                            s.method,
                            s.targetPercent,
                            "人工采纳 AI 审阅参考：" + s.reason + refSuffix,
                          );
                        }}
                      >{uiText("采纳至人工策略草稿")}</Button>
                    }
                  >
                    {uiText(result.advice.strategy.method === "margin"
                      ? "销售毛利目标"
                      : "成本加成率")}{uiText(" ")}
                    {result.advice.strategy.targetPercent}% ·{uiText(" ")}
                    {result.advice.strategy.reason}
                  </Banner>
                )}
              </>
            )}
          </>
        )}
      </div>
    </FormSection>
  );
}
async function request(url: string, init: RequestInit) {
  const r = await fetch(url, {
    ...init,
    credentials: "include",
    headers: {
      "X-Bambook-Locale": interfaceLocale(),
      ...getAuthHeaders(),
      ...((init.headers as Record<string, string>) || {}),
    },
  });
  if (r.status === 401 && !init.signal?.aborted) requestMistAuthRecheck();
  const b = await r.json().catch(() => null);
  if (!r.ok) throw Error(b?.error?.message || "AI 请求未完成；未修改报价");
  if (!b) throw Error("AI 未返回可核对回执");
  return b;
}
