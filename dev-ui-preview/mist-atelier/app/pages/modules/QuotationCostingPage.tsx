import {useEditorStepFocus} from '../../runtime/editorFocus';
import { isQuotationWriteOutOfScope } from './QuotationsPage';
import {useStableKeys} from './useStableKeys';
import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** Quote-entry professional costing; internal, manual and auditable, not AI prediction. */
import React from "react";
import {isServiceSupplier,productionSupplierUnavailableReason,supplierBusinessDay} from "../../../../../server/src/shared/mistSupplierStatus";
import {relationHoldReason,supplierRelationArchivedReason} from "../../../../../server/src/shared/mistRelationHold";
import {isCalendarDay} from "../../../../../server/src/shared/mistBusinessClock";
import {businessNow} from "../../runtime/businessClock";
import { ArrowLeft, Download } from "lucide-react";
import { FormFooter,
  Banner,
  Button,
  Card,
  CardHeader,
  Checkbox,
  DataTable,
  EmptyState,
  Facts,
  Field,
  FormGrid,
  FormSection,
  KeyValue,
  MistPage,
  Mono,
  PageHeader,
  Select,
  TextArea,
  TextInput,
  VerticalSteps,
} from "../../../../../components/mist";
import type { PlatformBom } from "../../../../../server/src/shared/mistPlatform";
import type { MistState } from "../../../../../server/src/shared/mistWorkspace";
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from "../../runtime/riskPrivacy";
import { hiddenSideContactData } from "../ConfirmationEmailPicker";
import {
  calculateQuoteCosting,
  quoteCostTarget,
  quotationCostingTarget,
  QUOTE_COST_KINDS,
  type QuoteCostComponent,
  type QuoteCostInput,
  type QuoteCostSnapshot,
  type QuoteCostResult,
} from "../../../../../server/src/shared/mistQuotationCosting";
import {
  freezeQuotationHistoryEvidence,
  type QuoteHistoryReference,
} from "../../../../../server/src/shared/mistQuotationHistoryEvidence";
import {
  QuotationHistoryEvidencePicker,
  FrozenHistoryEvidence,
} from "./QuotationCostEvidence";
import { QuotationCostAdvisor } from "./QuotationCostAdvisor";
import { DraftFiles } from "./fulfillmentKit";
import { useMistWorkspace } from "../../runtime/workspace";
import { useMistSession } from "../../runtime/auth";
import { useNav } from "../../nav";
import { View } from "../../../../../types";
import { useRouteDraft, useRouteScope } from "./useRouteDraft";
import { useUnsavedGuard } from "./useUnsavedGuard";
import { stableJson } from "../../../../../server/src/shared/stableJson";
import { downloadModuleCsv } from "./ModuleWorkbench";
import { shortWhen } from "./pageKit";
import { OptionInput } from '../OptionInput';
import { CHARGE_UNITS, UNITS, localizedUnitOptions } from '../../runtime/tradeOptions';
import { FailureNotice } from '../../runtime/FailureNotice';

export function quotationCostingDateErrors(
  sourceDate?: string,
  sourceValidUntil?: string,
): { sourceDate?: string; sourceValidUntil?: string } {
  const errors: { sourceDate?: string; sourceValidUntil?: string } = {};
  const sd = (sourceDate ?? '').trim();
  const sv = (sourceValidUntil ?? '').trim();
  if (sd && !isCalendarDay(sd)) {
    errors.sourceDate = '来源日期须为有效日期（YYYY-MM-DD）';
  }
  if (sv) {
    if (!isCalendarDay(sv)) {
      errors.sourceValidUntil = '来源有效期须为有效日期（YYYY-MM-DD）';
    } else if (sd && isCalendarDay(sd) && sv < sd) {
      errors.sourceValidUntil = '来源有效期不能早于来源日期';
    }
  }
  return errors;
}

const kinds: Record<QuoteCostComponent["kind"], string> = {
  yarn: "纱线 / 原料",
  weaving: "织造",
  dyeing: "染整",
  finishing: "后整理",
  fabric: "面料",
  trimming: "辅料",
  cmt: "CMT 加工",
  packaging: "包装",
  freight: "运费",
  insurance: "保险",
  bank: "银行费用",
  commission: "佣金",
  other: "其他",
};
const blankComponent = (): QuoteCostComponent => ({
  kind: "other",
  description: "",
  quantity: "1",
  unit: "",
  lossPercent: "0",
  unitPrice: "",
  basis: "",
  outsideSupplierPrice: false,
});
/** A confirmed reference cost becomes cost lines (materials with loss, labour, overhead), each citing the reference code. */
function referenceComponents(b: PlatformBom): QuoteCostComponent[] {
  if (b.costMasked) return [];
  const cite = `参考成本 ${b.code}`;
  return [
    ...b.lines.map((l) => ({ ...blankComponent(), kind: "fabric" as const, description: l.description, quantity: String(l.quantity), unit: l.unit, lossPercent: String(l.wastagePercent), unitPrice: String(l.unitCost), basis: cite })),
    ...(b.labor > 0 ? [{ ...blankComponent(), kind: "cmt" as const, description: "加工费", unitPrice: String(b.labor), unit: b.unit || "", basis: cite }] : []),
    ...(b.overhead > 0 ? [{ ...blankComponent(), kind: "other" as const, description: "其他费用", unitPrice: String(b.overhead), unit: b.unit || "", basis: cite }] : []),
  ];
}
function AllocationSummary({
  allocation,
  unit,
  currency,
}: {
  allocation: QuoteCostResult["allocation"];
  unit: string;
  currency: string;
}) {
  if (!allocation) return null;
  const u = uiUnit(unit);
  return (
    <Banner title={uiText("本报价行整笔费用分摊")}>
      {uiText("整笔合计")} {allocation.total} {currency} {uiText("÷ 本行报价数量")} {allocation.quantity} {u} {uiText("＝ 单位分摊")} {allocation.unitCost} {currency}/{u}
    </Banner>
  );
}
function componentEvidence(
  x: QuoteCostResult["components"][number],
  input: QuoteCostInput,
) {
  const unit = uiUnit(input.unit);
  const compUnit = uiUnit(x.unit);
  return x.scope === "per_line"
    ? ui`本行整笔：${x.quantity} ${compUnit} × ${x.unitPrice} ${input.currency} = ${x.lineAmount} ${input.currency}；按本行 ${input.allocationQuantity} ${unit} 分摊；单位计入 ${x.amount} ${input.currency}/${unit}；${x.basis}`
    : ui`每${unit}：${x.quantity} ${compUnit} × ${x.unitPrice} ${input.currency}；损耗 ${x.lossPercent}%；单位计入 ${x.amount} ${input.currency}/${unit}；${x.basis}`;
}
function Snapshot({
  r,
  state,
  costHidden: costHiddenProp = false,
  profitHidden: profitHiddenProp = false,
  supplierHidden: supplierHiddenProp = false,
}: {
  r: QuoteCostSnapshot;
  state?: MistState | null;
  costHidden?: boolean;
  profitHidden?: boolean;
  supplierHidden?: boolean;
}) {
  useInterfaceLanguage();
  const { go } = useNav(), session = useMistSession();
  const canReadCostPerm =
    session.hasPermission("pricing:read") ||
    session.hasPermission("reports:admin") ||
    session.hasPermission("quotations:approve") ||
    session.hasPermission("sensitive:cost");
  const canReadCustomers = session.hasPermission("relations:read");
  const costHidden = costHiddenProp || !canReadCostPerm;
  const profitHidden = profitHiddenProp || !session.hasPermission("sensitive:profit");
  const supplierHidden = supplierHiddenProp || !session.hasPermission("suppliers:read");
  const canOpenSuppliers = !supplierHidden && (session.canAccessView ? session.canAccessView(View.Suppliers) : true);
  const hiddenNames = collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers: !supplierHidden }, hiddenSideContactData(state, canReadCustomers, !supplierHidden).hiddenTerms);
  const maskText = (raw?: string) => (raw && hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : (raw || ""));
  return (
    <Card data-cost-snapshot={r.id}>
      <CardHeader title={uiText("核算记录")} sub={shortWhen(r.createdAt) + " · " + r.actor} />
      <div className="mist-card-body mist-col">
        <Facts
          items={[
            {
              label: "原报价条目",
              value: r.target.line.style + " · " + maskText(r.target.line.name),
            },
            {
              label: "来源路径",
              value:
                r.input.mode === "supplier" ? uiText("供应商成品报价") : uiText("专业逐项拆解"),
            },
            { label: "本次适用规格", value: maskText(r.input.sourceSpecification) },
            {
              label: "币种 / 单位",
              value: r.input.currency + " / " + uiUnit(r.input.unit) + (r.input.conversion ? ` → ${r.input.conversion.currency} / ${uiUnit(r.input.conversion.unit)}${ui`（汇率 ${r.input.conversion.rate}，单位系数 ${r.input.conversion.unitFactor}；${maskText(r.input.conversion.basis)}）`}` : ""),
            },
            {
              label: "单位参考成本",
              value: costHidden
                ? uiText("已隐藏")
                : r.result.cost + " " + quoteCostTarget(r.input).currency,
            },
            {
              label: "建议报价",
              value:
                profitHidden || r.result.suggestedQuotePrice == null
                  ? uiText("已隐藏")
                  : r.result.suggestedQuotePrice + " " + quoteCostTarget(r.input).currency,
            },
            {
              label: "人工拟报价",
              value: r.input.proposedPrice + " " + quoteCostTarget(r.input).currency,
            },
            {
              label: "是否写入报价",
              value: r.appliedPrice
                ? uiText("已人工选择写入")
                : uiText("仅保存依据，不改拟报价"),
            },
          ]}
        />
        <KeyValue
          items={[
            { label: "来源条件", value: maskText(r.input.sourceTerms) },
            {
              label: "本次适用数量",
              value: r.target.line.qty + " " + uiUnit(r.target.line.unit),
            },
            {
              label: "供应商成品基价",
              value:
                r.input.mode === "supplier"
                  ? costHidden
                    ? uiText("已隐藏")
                    : r.input.supplierPrice +
                      " " +
                      r.input.currency +
                      "/" +
                      uiUnit(r.input.unit)
                  : uiText("逐项拆解，不加成品基价"),
            },
            {
              label: "来源日期 / 有效期",
              value:
                r.input.sourceDate +
                " / " +
                (r.input.sourceValidUntil || uiText("未记录")),
            },
            { label: "成本依据", value: costHidden ? uiText("已隐藏") : maskText(r.input.basis) },
            {
              label: "定价策略",
              value:
                profitHidden || !r.input.method || r.input.targetPercent == null || String(r.input.targetPercent).trim() === ""
                  ? uiText("已隐藏")
                  : (r.input.method === "markup"
                      ? uiText("成本加成率")
                      : uiText("目标销售毛利率")) +
                    " " +
                    r.input.targetPercent +
                    "%" +
                    " · " +
                    maskText(r.input.strategyBasis),
            },
            {
              label: "供应商",
              value: r.supplier
                ? supplierHidden
                  ? uiText("已隐藏")
                  : r.supplier.code + " · " + r.supplier.name
                : r.input.mode === "supplier"
                  ? uiText("已隐藏")
                  : uiText("拆解路径，无成品报价基数"),
            },
            {
              label: "报价条款快照",
              value: maskText(r.target.deliveryTerms) + " / " + maskText(r.target.paymentTerms),
            },
            {
              label: "凭据附件",
              value:
                r.files.map((f) => maskText(f.name)).join("；") ||
                uiText("没有选取附件，依据为人工登记"),
            },
          ]}
        />
        {!costHidden && (
          <AllocationSummary
            allocation={r.result.allocation}
            unit={r.input.unit}
            currency={r.input.currency}
          />
        )}
        {r.historyEvidence ? (
          <FrozenHistoryEvidence evidence={r.historyEvidence} state={state} costHidden={costHidden} />
        ) : (r as { historyEvidenceMasked?: boolean }).historyEvidenceMasked ? (
          <KeyValue items={[{ label: "历史依据", value: uiText("已隐藏") }]} />
        ) : null}
        {r.supplier && canOpenSuppliers && (
          <Button onClick={() => go("suppliers", r.supplier!.id)}>{uiText("来源供应商")}</Button>
        )}
        {!costHidden && r.result.components.length > 0 && (
          <DataTable
            ariaLabel={uiText("冻结成本拆解")}
            rows={r.result.components.map((x, i) => ({ ...x, id: String(i) }))}
            rowKey={(x) => x.id}
            columns={[
              {
                key: "name",
                header: "项目 / 依据",
                width: "minmax(170px,1fr)",
                render: (x) => (
                  <span className="mist-col">
                    <span>
                      {uiText(kinds[x.kind])} · {maskText(x.description)}
                    </span>
                    <small className="mist-note">
                      {maskText(componentEvidence(x, r.input))}
                    </small>
                  </span>
                ),
              },
              {
                key: "amount",
                header: "单位计入",
                align: "right",
                width: "130px",
                render: (x) => x.amount + " " + r.input.currency,
              },
            ]}
          />
        )}
      </div>
    </Card>
  );
}
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

export function QuotationCostingPage() {
  const locale = useInterfaceLanguage();
  const w = useMistWorkspace(),
    session = useMistSession(),
    { route, go } = useNav(),
    scope = useRouteScope();
  const q = w.state?.market.quotations.find((x) => x.id === route.id),
    line = q?.lines.find(
      (l) => l.id === route.section?.slice("costing:".length),
    );
  const snapshots = q?.costingSnapshots || [],
    lineSnapshots = snapshots.filter((s) => s.lineId === line?.id),
    latest = lineSnapshots.at(-1);
  const canReadCostPerm =
    session.hasPermission("pricing:read") ||
    session.hasPermission("reports:admin") ||
    session.hasPermission("quotations:approve") ||
    session.hasPermission("sensitive:cost");
  const supplierHidden = !session.hasPermission("suppliers:read");
  const canReadCustomers = session.hasPermission("relations:read");
  const hiddenCounterparties = React.useMemo(
    () => (w.state ? collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers: !supplierHidden }, hiddenSideContactData(w.state, canReadCustomers, !supplierHidden).hiddenTerms) : []),
    [w.state, canReadCustomers, supplierHidden],
  );
  const maskCostText = React.useCallback(
    (raw?: string) => (raw && hiddenCounterparties.length ? replaceHiddenCounterpartyNames(raw, hiddenCounterparties) : (raw || "")),
    [hiddenCounterparties],
  );
  const initial = (): QuoteCostInput => ({
    mode: supplierHidden ? "breakdown" : "supplier",
    allocationQuantity: line?.qty || "",
    currency: q?.currency || "",
    unit: line?.unit || "",
    sourceSpecification: line?.specification || "",
    supplierId: "",
    supplierPrice: "",
    sourceDate: "",
    sourceValidUntil: "",
    sourceTerms: "",
    basis: "",
    fileIds: [],
    components: [],
    method: "markup",
    targetPercent: "",
    strategyBasis: "",
    proposedPrice: line?.price || "",
  });
  const [input, setInput] = useRouteDraft(initial),
    [step, setStep] = useRouteDraft(0),
    [editing, setEditing] = useRouteDraft(!latest),
    [origin, setOrigin] = useRouteDraft(() =>
      q && line ? quotationCostingTarget(q, line) : "",
    ),
    [applyPrice, setApplyPrice] = useRouteDraft(false),
    [failure, setFailure] = useRouteDraft("");
  const [busy, setBusy] = React.useState(false);
  const [hydrated, setHydrated] = useRouteDraft(() => Boolean(q && line));
  const stepRef=useEditorStepFocus(step);
  const [historyReference, setHistoryReference] = useRouteDraft<
    QuoteHistoryReference | undefined
  >(undefined);
  const [initialSnapshot, setInitialSnapshot] = useRouteDraft<string | null>(null);
  const lock = React.useRef(false);
  const lockOwner = React.useRef<symbol | null>(null);
  const key = `${session.sessionKey || session.user?.id || ''}\0${w.workspace?.id ?? ''}`,
    renderedRevision = validRevision(w.workspace?.revision),
    activeKey = React.useRef(key),
    prevKeyRef = React.useRef(key),
    prevRouteVersionRef = React.useRef(scope.version),
    scopeEpochRef = React.useRef(0),
    mountedRef = React.useRef(true),
    renderedRevisionRef = React.useRef<number | undefined>(renderedRevision),
    ackRevisionRef = React.useRef<number | undefined>(undefined),
    consumedRevisionRef = React.useRef<number | undefined>(undefined),
    lockedRevisionRef = React.useRef<number | undefined>(undefined),
    wasDirtyRef = React.useRef(false);
  const resolveRevision = (liveInput: number | undefined): number | undefined => {
    const fromGetter = validRevision(w.getLiveRevision?.());
    const fromInput = validRevision(liveInput);
    const live = fromGetter !== undefined && fromInput !== undefined ? Math.max(fromGetter, fromInput) : (fromGetter ?? fromInput);
    const consumed = consumedRevisionRef.current;
    const activeConsumed = consumed !== undefined && live !== undefined && live > consumed ? undefined : consumed;
    const ack = ackRevisionRef.current;
    const candidate = live !== undefined && ack !== undefined ? Math.max(live, ack) : (ack ?? live);
    if (activeConsumed !== undefined && candidate !== undefined && candidate <= activeConsumed) return undefined;
    return candidate;
  };
  const recordReceipt = (sentRevision: number | undefined, receipt: unknown, boundKey: string, boundScopeEpoch: number) => {
    if (!mountedRef.current || activeKey.current !== boundKey || scopeEpochRef.current !== boundScopeEpoch) return;
    const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
    if (nextRev !== undefined) {
      const consumed = consumedRevisionRef.current;
      if (consumed !== undefined) {
        if (nextRev > consumed) {
          consumedRevisionRef.current = undefined;
        } else {
          return;
        }
      }
      const prevAck = ackRevisionRef.current;
      ackRevisionRef.current = prevAck !== undefined && prevAck > nextRev ? prevAck : nextRev;
    } else if (sentRevision !== undefined) {
      const nextConsumed = consumedRevisionRef.current !== undefined ? Math.max(consumedRevisionRef.current, sentRevision) : sentRevision;
      consumedRevisionRef.current = nextConsumed;
      if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= nextConsumed) {
        ackRevisionRef.current = undefined;
      }
    }
  };
  const [uploading, setUploading] = React.useState(false);
  const canWriteQuotation = session.hasPermission("quotations:write");
  const outOfScope = Boolean(
    q && w.state && isQuotationWriteOutOfScope(q, w.state, w.workspace?.access, session.user?.id || ""),
  );
  const can = canWriteQuotation && canReadCostPerm && !outOfScope,
    frozen =
      q?.status !== "Draft" ||
      q?.approval?.status === "pending" ||
      !!q?.convertedOrderId,
    disabled =
      busy ||
      uploading ||
      w.saving ||
      w.loading ||
      !!w.pending ||
      !!w.pendingCreate ||
      !can ||
      frozen ||
      !!w.error;
  const patch = (field: keyof QuoteCostInput, value: any) => {
    setInput((x) => ({ ...x, [field]: value }));
    setFailure("");
  };
  const patchRow = (index: number, patch: Partial<QuoteCostComponent>) =>
    setInput((x) => ({
      ...x,
      components: x.components.map((r, i) =>
        i === index ? { ...r, ...patch } : r,
      ),
    }));
  // ord26：成本币种或单位与报价行不同时，带上折算（汇率、单位换算与依据）后按报价币种与单位出结果。
  const toEffective = (draft: QuoteCostInput): QuoteCostInput => {
    const convNeeded = !!q && !!line && (draft.currency.trim().toUpperCase() !== q.currency || draft.unit.trim() !== line.unit);
    if (!convNeeded) {
      const { conversion: _, ...rest } = draft;
      return rest;
    }
    const base = draft.conversion ?? { currency: q!.currency, unit: line!.unit, rate: "", unitFactor: "", basis: "" };
    return {
      ...draft,
      conversion: {
        ...base,
        currency: q!.currency,
        unit: line!.unit,
        rate: draft.currency.trim().toUpperCase() === q!.currency ? "1" : base.rate,
        unitFactor: draft.unit.trim() === line!.unit ? "1" : base.unitFactor,
      },
    };
  };
  const costingSnapshot = (draft: QuoteCostInput, history: QuoteHistoryReference | undefined, apply: boolean) =>
    stableJson({ input: toEffective(draft), historyReference: history ?? null, applyPrice: apply });
  const needsConversion = !!q && !!line && (input.currency.trim().toUpperCase() !== q.currency || input.unit.trim() !== line.unit);
  const conv = input.conversion ?? { currency: q?.currency || "", unit: line?.unit || "", rate: "", unitFactor: "", basis: "" };
  const patchConv = (patch: Partial<NonNullable<QuoteCostInput["conversion"]>>) => patch && setInput((x) => ({ ...x, conversion: { ...conv, ...x.conversion, ...patch, currency: q?.currency || "", unit: line?.unit || "" } }));
  const effective: QuoteCostInput = toEffective(input);
  const isEditing = Boolean(hydrated && q && line && route.section !== "cost-history" && editing && can && !frozen);
  const componentKeys = useStableKeys(input.components.length);
  const currentSnapshot = React.useMemo(
    () => stableJson({ input: effective, historyReference: historyReference ?? null, applyPrice }),
    [effective, historyReference, applyPrice],
  );
  // Cold deep-link / refresh: hydrate target, initial draft, editing mode, and dirty baseline once (q, line) first arrives.
  React.useLayoutEffect(() => {
    if (hydrated || !q || !line || route.section === "cost-history") return;
    const nextInput = initial();
    const nextEditing = !latest;
    componentKeys.reset(nextInput.components.length);
    setInput(nextInput);
    setStep(0);
    setEditing(nextEditing);
    setOrigin(quotationCostingTarget(q, line));
    setApplyPrice(false);
    setHistoryReference(undefined);
    setFailure("");
    setInitialSnapshot(
      nextEditing && can && !frozen
        ? costingSnapshot(nextInput, undefined, false)
        : null,
    );
    setHydrated(true);
  }, [hydrated, q, line, route.section]);
  React.useLayoutEffect(() => {
    if (isEditing && initialSnapshot === null) setInitialSnapshot(currentSnapshot);
  }, [isEditing, initialSnapshot, currentSnapshot, setInitialSnapshot]);
  React.useEffect(() => {
    if (!supplierHidden || input.mode !== "supplier") return;
    const nextDraft: QuoteCostInput = { ...input, mode: "breakdown", supplierId: "", supplierPrice: "" };
    const wasClean = initialSnapshot !== null && currentSnapshot === initialSnapshot;
    setInput(nextDraft);
    if (wasClean) {
      setInitialSnapshot(costingSnapshot(nextDraft, historyReference, applyPrice));
    }
  }, [supplierHidden, input, initialSnapshot, currentSnapshot, historyReference, applyPrice, setInput, setInitialSnapshot]);
  const draftDirty = isEditing && initialSnapshot !== null && currentSnapshot !== initialSnapshot;
  const dirty = !w.pending && !w.pendingCreate && draftDirty;
  const dirtyRef = React.useRef(draftDirty);
  const selfUploadStepsRef = React.useRef(0);
  const preUploadRevisionRef = React.useRef<number | undefined>(undefined);
  const unsaved = useUnsavedGuard({ dirty });
  React.useLayoutEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  React.useLayoutEffect(() => {
    dirtyRef.current = draftDirty;
    if (prevKeyRef.current !== key) {
      prevKeyRef.current = key;
      activeKey.current = key;
      prevRouteVersionRef.current = scope.version;
      scopeEpochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      renderedRevisionRef.current = renderedRevision;
      lockedRevisionRef.current = draftDirty ? renderedRevision : undefined;
      selfUploadStepsRef.current = 0;
      preUploadRevisionRef.current = undefined;
      wasDirtyRef.current = draftDirty;
      lock.current = false;
      lockOwner.current = null;
      setBusy(false);
      unsaved.restore();
      return;
    }
    if (prevRouteVersionRef.current !== scope.version) {
      prevRouteVersionRef.current = scope.version;
      scopeEpochRef.current += 1;
      renderedRevisionRef.current = renderedRevision;
      if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
        consumedRevisionRef.current = undefined;
      }
      lockedRevisionRef.current = draftDirty ? resolveRevision(renderedRevision) : undefined;
      selfUploadStepsRef.current = 0;
      preUploadRevisionRef.current = undefined;
      wasDirtyRef.current = draftDirty;
      lock.current = false;
      lockOwner.current = null;
      setBusy(false);
      unsaved.restore();
      return;
    }
    renderedRevisionRef.current = renderedRevision;
    if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
    if (draftDirty && !wasDirtyRef.current) {
      lockedRevisionRef.current = resolveRevision(renderedRevision);
      selfUploadStepsRef.current = 0;
    } else if (!draftDirty && wasDirtyRef.current) {
      lockedRevisionRef.current = undefined;
      selfUploadStepsRef.current = 0;
      preUploadRevisionRef.current = undefined;
    }
    wasDirtyRef.current = draftDirty;
  }, [key, renderedRevision, draftDirty, scope.version, unsaved.restore]);
  let calculation: ReturnType<typeof calculateQuoteCosting> | null = null,
    problem = "";
  try {
    calculation = calculateQuoteCosting(effective);
  } catch (e) {
    problem = e instanceof Error ? e.message : "待补齐核算输入";
  }
  // Confirmed reference costs that fit this exact line: same product or development version, or the line's unit and the quote currency.
  // Exclude server-masked BOM records (`costMasked: true`) so hidden costs are never imported as 0.
  const references = (w.state?.platform.boms || []).filter((b) => b.state === "Confirmed" && !b.costMasked && b.currency === input.currency && (!b.unit || b.unit === input.unit) && (b.productId ? b.productId === line?.productId : b.versionId ? b.versionId === line?.sourceVersionId : true));
  const back = () => unsaved.guard(() => go("quotations", q?.id || route.id, { detail: "full" }));
  const cancelEditing = () => {
    if (busy || uploading) return;
    unsaved.guard(() => {
      setEditing(false);
      setInitialSnapshot(null);
      setFailure("");
    });
  };
  const begin = () => {
    if (!q || !line || disabled) return;
    const canReadProfit = session.hasPermission("sensitive:profit");
    const nextInput: QuoteCostInput = latest
      ? {
          ...JSON.parse(JSON.stringify(latest.input)),
          ...(supplierHidden ? { mode: "breakdown" as const, supplierId: "", supplierPrice: "" } : {}),
          method: latest.input.method === "margin" ? "margin" : "markup",
          targetPercent: latest.input.targetPercent ?? "",
          ...(canReadProfit ? {} : { strategyBasis: "" }),
          allocationQuantity: line.qty,
          components: latest.input.components.map((r) => ({
            ...r,
            ...(r.scope === "per_line" ? { lineOnlyConfirmed: false } : {}),
          })),
        }
      : initial();
    componentKeys.reset(nextInput.components.length);
    setInput(nextInput);
    setOrigin(quotationCostingTarget(q, line));
    setStep(0);
    setApplyPrice(false);
    setHistoryReference(undefined);
    setFailure("");
    setInitialSnapshot(costingSnapshot(nextInput, undefined, false));
    unsaved.restore();
    setEditing(true);
  };
  const save = async () => {
    if (disabled || lock.current || !q || !line || !scope.isCurrent()) return;
    if (supplierHidden && input.mode === "supplier") {
      setFailure(uiText("当前账号无供应商查看权限，请改用分项核算"));
      return;
    }
    if (input.mode === "supplier" && w.state) {
      const sup = w.state.market.suppliers.find((s) => s.id === input.supplierId);
      if (!sup) {
        setFailure(uiText("所选供应商不存在，请重新选择"));
        return;
      }
      const day = supplierBusinessDay(businessNow());
      const unavail = sup.status
        ? productionSupplierUnavailableReason(sup, day)
        : isServiceSupplier(sup)
          ? "服务商不能作为生产供应商"
          : "";
      const blocked = unavail
        || supplierRelationArchivedReason(w.state, sup.id, supplierHidden)
        || relationHoldReason(w.state, { supplierId: sup.id }, supplierHidden);
      if (blocked) {
        setFailure(uiText(blocked));
        return;
      }
    }
    const trimmedSourceDate = String(input.sourceDate ?? "").trim();
    const trimmedSourceValidUntil = String(input.sourceValidUntil ?? "").trim();
    if (!trimmedSourceDate || !isCalendarDay(trimmedSourceDate)) {
      setFailure(uiText("来源日期须为有效日期（YYYY-MM-DD）"));
      return;
    }
    if (trimmedSourceValidUntil) {
      if (!isCalendarDay(trimmedSourceValidUntil)) {
        setFailure(uiText("来源有效期须为有效日期（YYYY-MM-DD）"));
        return;
      }
      if (trimmedSourceValidUntil < trimmedSourceDate) {
        setFailure(uiText("来源有效期不能早于来源日期"));
        return;
      }
    }
    if (!calculation) {
      setFailure(problem);
      return;
    }
    if (origin !== quotationCostingTarget(q, line)) {
      setFailure("报价条目或商业条件已变化，请重新载入后核算");
      return;
    }
    const startedKey = key;
    const boundScopeEpoch = scopeEpochRef.current;
    const token = Symbol();
    const released = dirtyRef.current;
    const liveRev = resolveRevision(renderedRevisionRef.current);
    const baseLocked = lockedRevisionRef.current;
    const expectedRevision = released
      ? (baseLocked !== undefined && selfUploadStepsRef.current > 0 && liveRev === baseLocked + selfUploadStepsRef.current ? liveRev : baseLocked)
      : liveRev;
    const isActive = () =>
      lockOwner.current === token &&
      scope.isCurrent() &&
      activeKey.current === startedKey &&
      scopeEpochRef.current === boundScopeEpoch;
    lockOwner.current = token;
    lock.current = true;
    setBusy(true);
    setFailure("");
    if (released) unsaved.release();
    try {
      const command = {
        type: "market.quotation.costing.save" as const,
        payload: {
          quotationId: q.id,
          lineId: line.id,
          expectedTarget: origin,
          input: calculation.input,
          applyPrice,
          ...(historyReference ? { historyReference } : {}),
        },
      };
      const r = expectedRevision !== undefined
        ? await w.run(command, { expectedRevision })
        : await w.run(command);
      recordReceipt(expectedRevision, r, startedKey, boundScopeEpoch);
      if (
        !r.result.snapshotId ||
        r.result.id !== q.id ||
        r.result.lineId !== line.id
      )
        throw Error("回执缺少准确核算快照，请核对原请求");
      if (isActive()) {
        lockedRevisionRef.current = undefined;
        selfUploadStepsRef.current = 0;
        preUploadRevisionRef.current = undefined;
        wasDirtyRef.current = false;
        setEditing(false);
        setInitialSnapshot(null);
      }
    } catch (e) {
      if (isActive()) {
        const errObj = e as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
        if (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') {
          selfUploadStepsRef.current = 0;
          preUploadRevisionRef.current = undefined;
          consumedRevisionRef.current = undefined;
          const nextRev = resolveRevision(renderedRevisionRef.current);
          if (nextRev !== undefined) lockedRevisionRef.current = nextRev;
        }
        if (released) unsaved.restore();
        const msg = e instanceof Error ? e.message : "核算未保存";
        if (!(e as { mistPendingCommand?: unknown })?.mistPendingCommand) w.dismissError?.(msg);
        setFailure(msg);
      }
    } finally {
      if (isActive()) {
        setBusy(false);
      }
      if (lockOwner.current === token) {
        lockOwner.current = null;
        lock.current = false;
      }
    }
  };
  const recover = async () => {
    if (busy || w.saving || lock.current || !scope.isCurrent()) return;
    const startedKey = key;
    const boundScopeEpoch = scopeEpochRef.current;
    const token = Symbol();
    const wasUpload = w.pending?.kind === "upload";
    const released = !wasUpload && dirtyRef.current;
    const isActive = () =>
      lockOwner.current === token &&
      scope.isCurrent() &&
      activeKey.current === startedKey &&
      scopeEpochRef.current === boundScopeEpoch;
    lockOwner.current = token;
    lock.current = true;
    setBusy(true);
    setFailure("");
    if (released) unsaved.release();
    const pendingExpectedRevision =
      validRevision(w.pending?.expectedRevision) ??
      (wasUpload ? preUploadRevisionRef.current : undefined) ??
      (dirtyRef.current ? lockedRevisionRef.current : undefined);
    try {
      const r = await w.recover();
      if (r) recordReceipt(pendingExpectedRevision, r, startedKey, boundScopeEpoch);
      if (!r) throw Error("原请求仍待核对，请稍后重试");
      if (wasUpload) {
        if (isActive()) {
          if (!wasDirtyRef.current && lockedRevisionRef.current === undefined) {
            wasDirtyRef.current = true;
            lockedRevisionRef.current = preUploadRevisionRef.current ?? pendingExpectedRevision;
          }
          preUploadRevisionRef.current = undefined;
          selfUploadStepsRef.current += 1;
          const recoveredFileId =
            typeof (r.result as { fileId?: unknown; id?: unknown } | undefined)?.fileId === "string"
              ? (r.result as { fileId: string }).fileId
              : typeof (r.result as { id?: unknown } | undefined)?.id === "string"
                ? (r.result as { id: string }).id
                : "";
          if (recoveredFileId) {
            setInput((prev) => ({
              ...prev,
              fileIds: [...new Set([...prev.fileIds, recoveredFileId])],
            }));
          }
        }
        return;
      }
      if (
        !r.result.snapshotId ||
        r.result.id !== q?.id ||
        r.result.lineId !== line?.id
      )
        throw Error("原请求回执不属于当前报价条目，请返回原业务核对");
      if (isActive()) {
        lockedRevisionRef.current = undefined;
        selfUploadStepsRef.current = 0;
        preUploadRevisionRef.current = undefined;
        wasDirtyRef.current = false;
        setEditing(false);
        setInitialSnapshot(null);
      }
    } catch (e) {
      if (isActive()) {
        if (released) unsaved.restore();
        setFailure(e instanceof Error ? e.message : "核对未完成");
      }
    } finally {
      if (isActive()) {
        setBusy(false);
      }
      if (lockOwner.current === token) {
        lockOwner.current = null;
        lock.current = false;
      }
    }
  };
  const profitHidden = !session.hasPermission("sensitive:profit");
  if (q && route.section === "cost-history")
    return (
      <MistPage>
        <Button icon={ArrowLeft} onClick={back}>{uiText("返回报价")}</Button>
        <PageHeader
          title={uiText("报价核算历史")}
          eyebrow={<Mono>{q.code}</Mono>}
        />
        <Banner variant="status" title={uiText("历史只读")}>{uiText("新条目与新版本需重新核算，不能把旧单价、规格或策略自动沿用。")}</Banner>
        {snapshots.length ? (
          <div className="mist-col">
            {[...snapshots].reverse().map((r) => {
              const targetLine = q.lines.find((item) => item.id === r.lineId);
              const snapCostHidden =
                Boolean((q as { costMasked?: boolean }).costMasked) ||
                Boolean((r.target?.line as { costMasked?: boolean } | undefined)?.costMasked) ||
                Boolean((targetLine as { costMasked?: boolean } | undefined)?.costMasked);
              return <Snapshot key={r.id} r={r} state={w.state} costHidden={snapCostHidden} profitHidden={profitHidden} supplierHidden={supplierHidden} />;
            })}
          </div>
        ) : (
          <EmptyState title={uiText("本报价尚无核算历史")} />
        )}
      </MistPage>
    );
  if (!q || !line || !hydrated)
    return (
      <MistPage>
        <PageHeader title={uiText(route.section === "cost-history" ? "报价核算历史" : "报价条目核算")} />
        {w.error && (
          <FailureNotice title={uiText("读取失败")} detail={uiText(w.error)} retry={() =>
                  void w.refresh().catch((e) => {
                    if (scope.isCurrent()) setFailure(e.message);
                  })} retryLabel={uiText("重试读取")} />
        )}
        {failure && (
          <FailureNotice title={uiText("重试未完成")} detail={uiText(failure)} />
        )}
        <EmptyState
          title={uiText(w.loading ? route.section === "cost-history" ? "正在读取报价资料" : "正在读取准确条目" : !w.state ? "报价资料未读取" : "未找到指定报价条目")}
          action={<Button onClick={back}>{uiText("返回报价")}</Button>}
        />
      </MistPage>
    );
  const dateErrors = quotationCostingDateErrors(input.sourceDate, input.sourceValidUntil);
  const inputField = (
    field: keyof QuoteCostInput,
    label: string,
    required = true,
    hint?: string,
  ) => {
    const fieldError = field === 'sourceDate'
      ? dateErrors.sourceDate
      : field === 'sourceValidUntil'
        ? dateErrors.sourceValidUntil
        : undefined;
    return (
      <Field label={uiText(label)} required={required} hint={uiText(hint)} error={fieldError ? uiText(fieldError) : undefined}>
        <TextInput
          aria-label={uiText(label)}
          type={field === 'sourceDate' || field === 'sourceValidUntil' ? 'date' : 'text'}
          value={String(input[field] ?? '')}
          disabled={disabled}
          onChange={(e) => patch(field, e.target.value)}
        />
      </Field>
    );
  };
  const costHidden =
    !canReadCostPerm ||
    Boolean((q as { costMasked?: boolean }).costMasked) ||
    Boolean((line as { costMasked?: boolean }).costMasked);
  return (
    <MistPage>
      <Button icon={ArrowLeft} onClick={back}>{uiText("返回报价")}</Button>
      <PageHeader description={ui`${maskCostText(line.name)} · ${line.qty} ${uiUnit(line.unit)} · ${q.currency}`}
        title={uiText("报价条目核算")}
        eyebrow={<Mono>{q.code + " · " + maskCostText(line.style)}</Mono>}
        actions={
          !editing && can && !frozen ? (
            <Button disabled={disabled} onClick={begin}>{uiText("新建核算")}</Button>
          ) : undefined
        }
      />
      {w.error && (
        <FailureNotice title={uiText("读取失败")} detail={uiText(w.error)} retry={() =>
                void w.refresh().catch((e) => {
                  if (scope.isCurrent()) setFailure(e.message);
                })} retryLabel={uiText("重试读取")} />
      )}
      {failure && (
        <FailureNotice title={uiText("核算未完成")} detail={uiText(failure)} />
      )}
      {w.pending && !w.saving && (
        <Banner
          tone="warn"
          title={uiText("上次提交结果待核对")}
          actions={
            <Button disabled={busy} onClick={() => void recover()}>{uiText("核对原请求")}</Button>
          }
        >{uiText("核对原请求，不重新保存或写入报价。")}</Banner>
      )}
      {(!can || frozen) && (
        <Banner variant="status" title={uiText(can ? "本版本只读" : !canWriteQuotation ? "没有报价写权限" : !canReadCostPerm ? "没有报价成本查看权限" : "只读查看")}>{uiText("审批中、已发送或已转单的报价不能改核算；需要改价时从报价主线建立适用新版本。")}</Banner>
      )}
      {isEditing ? (
        <div ref={stepRef} className="mist-wizard" role="group" aria-label={(locale === 'en-US' ? `Step ${step + 1}` : `第 ${step + 1} 步`)+' · '+uiText(['成本来源与拆解','本次报价策略','核对并冻结'][step])} tabIndex={-1}>
          <VerticalSteps
            current={String(step)}
            onSelect={(v) => {
              if (!disabled && Number(v) <= step) setStep(Number(v));
            }}
            steps={[
              { id: "0", label: "成本来源与拆解" },
              { id: "1", label: "本次报价策略" },
              { id: "2", label: "核对并冻结" },
            ]}
          />
          <Card>
            {step === 0 ? (
              <>
                <FormSection title={uiText("成本来源")}>
                  <FormGrid>
                    <Field label={uiText("核算路径")}>
                      <Select
                        aria-label={uiText("核算路径")}
                        disabled={disabled}
                        value={input.mode}
                        onChange={(e) => {
                          componentKeys.reset(0);
                          setInput((x) => ({
                            ...x,
                            mode: e.target.value as QuoteCostInput["mode"],
                            supplierId: "",
                            supplierPrice: "",
                            components: [],
                          }));
                        }}
                        options={[
                          ...(supplierHidden
                            ? []
                            : [{
                                value: "supplier",
                                label: "供应商报价",
                              }]),
                          {
                            value: "breakdown",
                            label: "分项核算",
                          },
                        ]}
                      />
                    </Field>
                    {inputField("currency", "成本币种")}
                    {inputField("unit", "成本计价单位")}
                    {needsConversion && q && line && (
                      <>
                        {input.currency.trim().toUpperCase() !== q.currency && (
                          <Field label={ui`折算汇率（1 ${input.currency.trim().toUpperCase()} = ? ${q.currency}）`} required>
                            <TextInput aria-label={uiText("折算汇率")} disabled={disabled} value={conv.rate} onChange={(e) => patchConv({ rate: e.target.value })} />
                          </Field>
                        )}
                        {input.unit.trim() !== line.unit && (
                          <Field label={ui`单位换算（1 ${line.unit} = ? ${input.unit.trim()}）`} required>
                            <TextInput aria-label={uiText("单位换算系数")} disabled={disabled} value={conv.unitFactor} onChange={(e) => patchConv({ unitFactor: e.target.value })} />
                          </Field>
                        )}
                        <Field label={uiText("折算依据")} required>
                          <TextInput aria-label={uiText("折算依据")} disabled={disabled} value={conv.basis} onChange={(e) => patchConv({ basis: e.target.value })} />
                        </Field>
                      </>
                    )}
                    {inputField("sourceSpecification", "适用规格")}
                    {inputField("sourceDate", "来源日期")}
                    {inputField("sourceValidUntil", "来源有效期", false)}
                    {input.mode === "supplier" && (
                      supplierHidden ? (
                        <Field label={uiText("来源供应商")}>
                          <TextInput readOnly disabled value={uiText("已隐藏")} />
                        </Field>
                      ) : (
                        <>
                          <Field label={uiText("来源供应商")} required>
                            <Select
                              aria-label={uiText("来源供应商")}
                              disabled={disabled}
                              value={input.supplierId}
                              onChange={(e) =>
                                patch("supplierId", e.target.value)
                              }
                              options={(() => {
                                const day = supplierBusinessDay(businessNow());
                                const supReason = (s: NonNullable<MistState["market"]["suppliers"]>[number]) =>
                                  (s.status ? productionSupplierUnavailableReason(s, day) : (isServiceSupplier(s) ? "服务商不能作为生产供应商" : ""))
                                  || (w.state ? supplierRelationArchivedReason(w.state, s.id, supplierHidden) : "")
                                  || (w.state ? relationHoldReason(w.state, { supplierId: s.id }, supplierHidden) : "");
                                return [
                                  { value: "", label: "选择准确供应商" },
                                  ...(w.state?.market.suppliers || [])
                                    .filter((s) => !supReason(s) || (Boolean(input.supplierId) && s.id === input.supplierId))
                                    .map((s) => {
                                      const reason = supReason(s);
                                      return {
                                        value: s.id,
                                        label: reason
                                          ? `${s.code} · ${s.name}（${uiText("不可用")}：${uiText(reason)}）`
                                          : s.code + " · " + s.name,
                                        preserveLabel: true,
                                      };
                                    }),
                                ];
                              })()}
                            />
                          </Field>
                          {inputField("supplierPrice", "供应商成品单价")}
                        </>
                      )
                    )}
                    <Field label={uiText("来源交付与费用包含条件")} full required>
                      <TextArea
                        aria-label={uiText("来源交付与费用包含条件")}
                        value={input.sourceTerms}
                        disabled={disabled}
                        onChange={(e) => patch("sourceTerms", e.target.value)}
                      />
                    </Field>
                    <Field label={uiText("成本来源依据")} full required>
                      <TextArea
                        aria-label={uiText("成本来源依据")}
                        disabled={disabled}
                        value={input.basis}
                        onChange={(e) => patch("basis", e.target.value)}
                      />
                    </Field>
                    <div
                      className="mist-field"
                      data-full
                      role="group"
                      aria-label={uiText("来源凭据附件")}
                    >
                      <span className="mist-field-label">{uiText("来源凭据附件")}</span>
                      <DraftFiles
                        ids={input.fileIds}
                        disabled={busy || w.saving || w.loading || !!w.pending || !!w.pendingCreate || !can || frozen || !!w.error}
                        onFilesUploaded={count => {
                          if (mountedRef.current && activeKey.current === key && count > 0) {
                            if (!wasDirtyRef.current) {
                              wasDirtyRef.current = true;
                              const liveAfter = resolveRevision(renderedRevisionRef.current);
                              lockedRevisionRef.current = preUploadRevisionRef.current
                                ?? (liveAfter !== undefined && liveAfter >= count ? liveAfter - count : liveAfter);
                            }
                            preUploadRevisionRef.current = undefined;
                            selfUploadStepsRef.current += count;
                          }
                        }}
                        onBusyChange={nextBusy => {
                          if (nextBusy && !wasDirtyRef.current && lockedRevisionRef.current === undefined) {
                            preUploadRevisionRef.current = resolveRevision(renderedRevisionRef.current);
                          }
                          setUploading(nextBusy);
                        }}
                        onChange={(ids) => patch("fileIds", ids)}
                      />
                    </div>
                  </FormGrid>
                </FormSection>
                <CardHeader
                  title={
                    uiText(input.mode === "supplier"
                      ? "未包含的额外费用"
                      : "成本明细")
                  }
                  tools={
                    <span className="mist-row">
                    {input.mode === "breakdown" && references.length > 0 && (
                      <Select
                        aria-label={uiText("引用参考成本")}
                        value=""
                        disabled={disabled}
                        placeholder={uiText("引用参考成本")}
                        options={references.map((b) => ({ value: b.id, label: `${b.code} · ${b.description.slice(0, 30)} · ${b.total} ${b.currency}`, preserveLabel: true }))}
                        onChange={(e) => { const b = references.find((x) => x.id === e.target.value); if (b) patch("components", [...input.components, ...referenceComponents(b)]); }}
                      />
                    )}
                    <Button
                      disabled={disabled || input.components.length >= 100}
                      onClick={() =>
                        patch("components", [
                          ...input.components,
                          blankComponent(),
                        ])
                      }
                    >{uiText("增加成本项")}</Button>
                    </span>
                  }
                />
                {input.components.some((r) => r.scope === "per_line") && (
                  <Banner title={uiText("分摊数量绑定准确报价行")}>{uiText("当前")} {line.qty} {uiUnit(line.unit)}{uiText("，仅本行，不使用整份报价数量或将同一费用再次分给其他行。报价数量变化须重新核算；税费、MOQ、可否退还及费用范围仍须人工写入依据，不自动认定。")}</Banner>
                )}
                {input.components.map((r, i) => (
                  <FormSection key={componentKeys.keys[i]} title={ui`第${i + 1}项成本`}>
                    <FormGrid>
                      <Field label={uiText("费用计入范围")} required>
                        <Select
                          aria-label={ui`成本${i + 1}计入范围`}
                          disabled={disabled}
                          value={r.scope || "per_unit"}
                          options={[
                            { value: "per_unit", label: "每个报价计价单位" },
                            {
                              value: "per_line",
                              label: "仅本报价行的整笔费用",
                            },
                          ]}
                          onChange={(e) =>
                            patchRow(i, {
                              scope: e.target
                                .value as QuoteCostComponent["scope"],
                              lineOnlyConfirmed: false,
                            })
                          }
                        />
                      </Field>
                      <Field label={uiText("类型")}>
                        <Select
                          aria-label={ui`成本${i + 1}类型`}
                          disabled={disabled}
                          value={r.kind}
                          options={QUOTE_COST_KINDS.filter(
                            (k) =>
                              input.mode === "breakdown" ||
                              [
                                "packaging",
                                "freight",
                                "insurance",
                                "bank",
                                "commission",
                                "other",
                              ].includes(k),
                          ).map((value) => ({ value, label: uiText(kinds[value]) }))}
                          onChange={(e) =>
                            patchRow(i, {
                              kind: e.target
                                .value as QuoteCostComponent["kind"],
                            })
                          }
                        />
                      </Field>
                      {(
                        [
                          "description",
                          "quantity",
                          "unit",
                          "lossPercent",
                          "unitPrice",
                          "basis",
                        ] as const
                      ).map((field, j) => (
                        <Field
                          key={field}
                          hint={
                            uiText(r.scope === "per_line" && field === "lossPercent"
                              ? "整笔费用不再加损耗，明确填0；材料损耗使用按单位路径。"
                              : undefined)
                          }
                          label={
                            uiText([
                              "项目名称",
                              r.scope === "per_line"
                                ? "整笔计费数量"
                                : "每单位耗用量",
                              r.scope === "per_line" ? "计费单位" : "耗用单位",
                              "损耗率 %",
                              "原币单价",
                              "项目依据",
                            ][j])
                          }
                          required
                        >
                          {field === "unit" ? (
                            <OptionInput
                              ariaLabel={ui`成本${i + 1}单位`}
                              options={localizedUnitOptions(r.scope === "per_line" ? CHARGE_UNITS : UNITS)}
                              value={r[field]}
                              disabled={disabled}
                              onChange={(value) => patchRow(i, { [field]: value })}
                            />
                          ) : (
                          <TextInput
                            aria-label={ui`成本${i + 1}${uiText(["名称", "用量", "单位", "损耗", "单价", "依据"][j])}`}
                            value={r[field]}
                            disabled={disabled}
                            onChange={(e) =>
                              patchRow(i, { [field]: e.target.value })
                            }
                          />
                          )}
                        </Field>
                      ))}
                      {r.scope === "per_line" && (
                        <Checkbox
                          label={ui`已确认第${i + 1}项整笔费用仅归属本报价行，未重复计入其他行`}
                          disabled={disabled}
                          checked={r.lineOnlyConfirmed === true}
                          onChange={(value) =>
                            patchRow(i, { lineOnlyConfirmed: value })
                          }
                        />
                      )}
                      {input.mode === "supplier" && (
                        <Checkbox
                          label={ui`已确认第${i + 1}项不包含在供应商成品价中`}
                          disabled={disabled}
                          checked={r.outsideSupplierPrice}
                          onChange={(value) =>
                            patchRow(i, { outsideSupplierPrice: value })
                          }
                        />
                      )}
                    </FormGrid>
                    <div className="mist-card-body">
                      <Button
                        disabled={disabled}
                        onClick={() => {
                          componentKeys.removeAt(i);
                          patch(
                            "components",
                            input.components.filter((_, n) => n !== i),
                          );
                        }}
                      >{uiText("移除此成本项")}</Button>
                    </div>
                  </FormSection>
                ))}
              </>
            ) : step === 1 ? (
              <FormSection
                title={uiText("本次交易的人工报价策略")}
              >
                <FormGrid>
                  <Field label={uiText("利润计算方式")}>
                    <Select
                      aria-label={uiText("利润计算方式")}
                      value={input.method}
                      disabled={disabled}
                      options={[
                        {
                          value: "markup",
                          label: "成本加成率：成本 × (1＋比例)",
                        },
                        {
                          value: "margin",
                          label: "销售毛利目标：成本 ÷ (1－比例)",
                        },
                      ]}
                      onChange={(e) => patch("method", e.target.value)}
                    />
                  </Field>
                  {inputField("targetPercent", "目标百分比")}
                  {inputField("proposedPrice", "人工拟报价")}
                  <Field
                    label={uiText("本次报价策略依据")}
                    full
                    required
                  >
                    <TextArea
                      aria-label={uiText("本次报价策略依据")}
                      disabled={disabled}
                      value={input.strategyBasis}
                      onChange={(e) => patch("strategyBasis", e.target.value)}
                    />
                  </Field>
                </FormGrid>
                <QuotationCostAdvisor
                  workspaceId={w.workspace?.id || ""}
                  revision={w.workspace?.revision ?? 0}
                  sessionKey={session.sessionKey}
                  quotationId={q.id}
                  lineId={line.id}
                  expectedTarget={quotationCostingTarget(q, line)}
                  input={effective}
                  historyReference={historyReference}
                  permitted={
                    session.hasPermission("ai:chat") &&
                    session.hasPermission("quotations:read") &&
                    session.hasPermission("quotations:write") &&
                    (session.hasPermission("pricing:read") ||
                      session.hasPermission("reports:admin") ||
                      session.hasPermission("quotations:approve") ||
                      session.hasPermission("sensitive:cost"))
                  }
                  disabled={disabled}
                  onAdopt={(method, targetPercent, strategyBasis) =>
                    setInput((x) => ({
                      ...x,
                      method,
                      targetPercent,
                      strategyBasis,
                    }))
                  }
                />
                <QuotationHistoryEvidencePicker
                  state={w.state!}
                  quote={q}
                  line={line}
                  value={historyReference}
                  disabled={disabled}
                  costHidden={costHidden}
                  onChange={setHistoryReference}
                />
              </FormSection>
            ) : (
              <>
                <CardHeader title={uiText("核对本次核算与写入范围")} />
                <div className="mist-card-body mist-col">
                  <Facts
                    items={[
                      {
                        label: "单位参考成本",
                        value: calculation
                          ? calculation.result.cost + " " + (q?.currency || input.currency)
                          : "—",
                      },
                      {
                        label: "建议报价",
                        value: calculation
                          ? calculation.result.suggestedQuotePrice +
                            " " +
                            (q?.currency || input.currency)
                          : "—",
                      },
                      {
                        label: "人工拟报价",
                        value: input.proposedPrice + " " + (q?.currency || input.currency),
                      },
                      {
                        label: "预计单位价差",
                        value: calculation
                          ? calculation.result.unitDifference +
                            " " +
                            (q?.currency || input.currency)
                          : "—",
                      },
                      {
                        label: "拟报价毛利参考",
                        value: !calculation
                          ? "—"
                          : calculation.result.marginPercent === null
                            ? uiText("无有效售价")
                            : calculation.result.marginPercent + "%",
                      },
                    ]}
                  />
                  <KeyValue
                    items={[
                      {
                        label: "来源路径 / 基价",
                        value:
                          input.mode === "supplier"
                            ? uiText("供应商成品报价") +
                              " " +
                              input.supplierPrice +
                              " " +
                              input.currency
                            : uiText("逐项专业拆解，无成品基价"),
                      },
                      { label: "来源条件", value: input.sourceTerms },
                      {
                        label: "来源日期 / 有效期",
                        value:
                          input.sourceDate +
                          " / " +
                          (input.sourceValidUntil || uiText("未记录")),
                      },
                      {
                        label: "成本项复核",
                        value:
                          calculation?.result.components
                            .map(
                              (x) =>
                                x.description +
                                "：" +
                                componentEvidence(x, input),
                            )
                            .join("；") || uiText("没有额外成本项"),
                      },
                      { label: "成本依据", value: input.basis },
                      { label: "本次策略", value: input.strategyBasis },
                      {
                        label: "适用规格 / 单位",
                        value: input.sourceSpecification + " / " + uiUnit(input.unit),
                      },
                    ]}
                  />
                  <AllocationSummary
                    allocation={calculation?.result.allocation}
                    unit={input.unit}
                    currency={input.currency}
                  />
                  {historyReference && (
                    <Banner title={uiText("本次同时冻结人工历史依据")}>{uiText("来源报价 / 条目：")}{historyReference.quotationId} / {historyReference.lineId}{uiText("；采用理由：")}{historyReference.reason}{uiText("。不自动采用历史价格。")}</Banner>
                  )}
                  <Checkbox
                    label={uiText("我确认将人工拟报价写入这条报价行")}
                    checked={applyPrice}
                    disabled={disabled}
                    onChange={setApplyPrice}
                  />
                  <Banner variant="status" tone="warn" title={uiText("待业务审批")} />
                </div>
              </>
            )}
            <FormFooter>
              <span className="mist-note">{locale === 'en-US' ? `Step ${step + 1}/3` : `第${step + 1}/3步`}</span>
              <span className="mist-spacer" />
              {lineSnapshots.length > 0 && (
                <Button disabled={busy || uploading} onClick={cancelEditing}>{uiText("取消")}</Button>
              )}
              {step > 0 && (
                <Button disabled={disabled} onClick={() => setStep(step - 1)}>{uiText("上一步")}</Button>
              )}
              {step < 2 ? (
                <Button
                  variant="primary"
                  disabled={disabled}
                  onClick={() => {
                    if (step === 0) {
                      try {
                        calculateQuoteCosting({
                          ...effective,
                          targetPercent: "0",
                          strategyBasis: "仅校验成本来源，未记录策略",
                        });
                      } catch (e) {
                        setFailure(
                          e instanceof Error ? e.message : "请补齐本步来源",
                        );
                        return;
                      }
                    }
                    if (step === 1) {
                      try {
                        freezeQuotationHistoryEvidence(
                          w.state!,
                          q,
                          line,
                          historyReference,
                        );
                      } catch (e) {
                        setFailure(
                          e instanceof Error ? e.message : "请核对历史依据",
                        );
                        return;
                      }
                    }
                    if (step === 1 && !calculation) {
                      setFailure(problem);
                      return;
                    }
                    setFailure("");
                    setStep(step + 1);
                  }}
                >{uiText("下一步")}</Button>
              ) : (
                <Button
                  variant="primary"
                  disabled={disabled || !calculation}
                  loading={busy}
                  onClick={() => void save()}
                >{uiText("保存核算")}</Button>
              )}
            </FormFooter>
          </Card>
        </div>
      ) : lineSnapshots.length ? (
        <div className="mist-col">
          {[...lineSnapshots].reverse().map((r) => (
            <Snapshot
              key={r.id}
              r={r}
              state={w.state}
              costHidden={costHidden}
              profitHidden={profitHidden}
              supplierHidden={supplierHidden}
            />
          ))}
        </div>
      ) : (
        <EmptyState
          title={uiText("本条目尚无专业核算快照")}
        />
      )}
      {lineSnapshots.length > 0 && (
        <Button
          icon={Download}
          onClick={() =>
            downloadModuleCsv(
              "报价条目核算.csv",
              [
                "快照",
                "模型",
                "日期",
                "成本",
                "币种",
                "单位",
                "建议报价",
                "人工拟报价",
                "写入售价",
                "成本依据",
                "策略依据",
                "人工历史依据冻结原文",
                "本行整笔费用分摊",
                "成本项冻结原文",
              ],
              lineSnapshots.map((r) => [
                r.id,
                r.modelVersion,
                r.createdAt,
                costHidden ? uiText("已隐藏") : r.result.cost,
                r.input.currency,
                r.input.unit,
                profitHidden || r.result.suggestedQuotePrice == null ? uiText("已隐藏") : r.result.suggestedQuotePrice,
                r.input.proposedPrice,
                r.appliedPrice ? "是" : "否",
                costHidden ? uiText("已隐藏") : maskCostText(r.input.basis),
                profitHidden ? uiText("已隐藏") : maskCostText(r.input.strategyBasis),
                (r as { historyEvidenceMasked?: boolean }).historyEvidenceMasked
                  ? uiText("已隐藏")
                  : r.historyEvidence
                    ? costHidden || profitHidden
                      ? uiText("已隐藏")
                      : maskCostText(JSON.stringify(
                          !canReadCustomers && r.historyEvidence.source?.customerNameAtCapture
                            ? {
                                ...r.historyEvidence,
                                source: {
                                  ...r.historyEvidence.source,
                                  customerNameAtCapture: uiText("已隐藏"),
                                },
                              }
                            : r.historyEvidence,
                        ))
                    : "未选历史依据",
                costHidden
                  ? uiText("已隐藏")
                  : r.result.allocation
                    ? maskCostText(JSON.stringify(r.result.allocation))
                    : "没有整笔分摊",
                costHidden
                  ? uiText("已隐藏")
                  : maskCostText(JSON.stringify(
                      supplierHidden
                        ? r.result.components.map((c) => {
                            const rec = c as unknown as Record<string, unknown>;
                            if (!('supplierName' in rec) && !('supplierId' in rec) && !('supplier' in rec)) return c;
                            const next = { ...rec };
                            if (next.supplierName) next.supplierName = uiText("已隐藏");
                            if (next.supplier) next.supplier = uiText("已隐藏");
                            if (next.supplierId) next.supplierId = uiText("已隐藏");
                            return next;
                          })
                        : r.result.components,
                    )),
              ]),
            )
          }
        >{uiText("导出本条目核算")}</Button>
      )}
      {unsaved.dialog}
    </MistPage>
  );
}
