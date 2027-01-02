import {useEditorStepFocus} from '../../runtime/editorFocus';
import { isQuotationWriteOutOfScope } from './QuotationsPage';
import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import {businessNow} from '../../runtime/businessClock';
import React from "react";
import { ArrowLeft, Download } from "lucide-react";
import { FormFooter,
  Banner,
  Button,
  Card,
  CardHeader,
  Checkbox,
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
import {
  QUOTE_FEEDBACK_KINDS,
  QUOTE_FEEDBACK_REASONS,
  quotationFeedbackTarget,
  validateQuoteFeedback,
  type QuoteFeedbackInput,
  type QuoteFeedbackRecord,
  type QuoteFeedbackReason,
} from "../../../../../server/src/shared/mistQuotationFeedback";
import { marketBusinessDate } from "../../../../../server/src/shared/mistMarket";
import { relationHoldReason } from "../../../../../server/src/shared/mistRelationHold";
import { stableJson } from "../../../../../server/src/shared/stableJson";
import { useMistWorkspace } from "../../runtime/workspace";
import { useMistSession } from "../../runtime/auth";
import { useNav } from "../../nav";
import { useRouteDraft, useRouteScope } from "./useRouteDraft";
import { useUnsavedGuard } from "./useUnsavedGuard";
import { downloadModuleCsv } from "./ModuleWorkbench";
import { DraftFiles } from "./fulfillmentKit";
import { OptionInput } from '../OptionInput';
import { FEEDBACK_CHANNELS } from '../../runtime/tradeOptions';
import { FailureNotice } from '../../runtime/FailureNotice';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
const origins = {
  customer: "客户明确说明",
  business: "业务判断（非客户原话）",
  unknown: "客户未说明 / 原因未知",
};
function Record({
  r,
  corrected,
  canCorrect,
  canReadCustomers = true,
  maskText = (raw?: string) => raw || "",
  onCorrect,
  onRevise,
}: {
  r: QuoteFeedbackRecord;
  corrected: boolean;
  canCorrect: boolean;
  canReadCustomers?: boolean;
  maskText?: (raw?: string) => string;
  onCorrect: () => void;
  /** ord21：客户还价且报价可出新版本时，按还价单价 / 数量预填新版本。 */
  onRevise?: () => void;
}) {
  const safeContact = canReadCustomers ? r.input.contact : (r.input.contact ? uiText("已隐藏") : "");
  return (
    <Card>
      <CardHeader
        title={uiText(QUOTE_FEEDBACK_KINDS[r.input.kind])}
        sub={`${r.input.receivedOn} · ${safeContact}`}
        tools={
          canCorrect && !corrected ? (
            <span className="mist-row">
              {onRevise && r.input.kind === "counteroffer" && r.input.lines.some((l) => l.price || l.quantity) && (
                <Button variant="primary" onClick={onRevise}>{uiText("按还价建新版本")}</Button>
              )}
              {canReadCustomers && <Button onClick={onCorrect}>{uiText("追加更正")}</Button>}
            </span>
          ) : undefined
        }
      />
      <div className="mist-card-body mist-col">
        <Mono preserve>{r.id}</Mono>
        {corrected && (
          <Banner variant="status" title={uiText("已有后续更正")}>{uiText("原反馈保留供追溯，不将这条旧表述作为当前结论。")}</Banner>
        )}
        {r.input.correctionOfId && (
          <Banner title={uiText("追加更正记录")} preserveText>
            {r.input.correctionOfId} · {maskText(r.input.correctionReason)}
          </Banner>
        )}
        <Facts
          items={[
            {
              label: "准确报价版本",
              value: r.target.code + " · V" + r.target.revision,
            },
            { label: "冻结客户", value: canReadCustomers ? r.target.customerName : (r.target.customerName ? uiText("已隐藏") : "") },
            { label: "反馈渠道", value: maskText(r.input.channel) },
            { label: "原因来源", value: uiText(origins[r.input.reasonOrigin]) },
            {
              label: "原因分类",
              value: r.input.reasons
                .map((x) => uiText(QUOTE_FEEDBACK_REASONS[x]))
                .join(" / "),
            },
            { label: "下次跟进", value: r.input.followUpOn || uiText("未安排") },
          ]}
        />
        <KeyValue
          items={[
            { label: "反馈事实与来源", value: maskText(r.input.evidence) },
            { label: "原因说明与已知范围", value: maskText(r.input.reasonDetail) },
            { label: "下一步动作", value: maskText(r.input.nextAction) },
            {
              label: "客户提出整体条件",
              value: maskText(r.input.requestedTerms) || uiText("未提出变更"),
            },
            {
              label: "原报价条件",
              value:
                maskText(r.target.deliveryTerms) +
                " / " +
                maskText(r.target.paymentTerms) +
                ` · ${uiText("有效期")} ` +
                r.target.validUntil,
            },
            { label: "登记人 / 时间", value: r.actor + " · " + r.createdAt },
            {
              label: "冻结附件",
              value:
                r.files.map((f) => maskText(f.name)).join("；") ||
                uiText("未选附件，人工登记依据"),
            },
          ]}
        />
        {r.input.lines.map((l) => {
          const old = r.target.lines.find((x) => x.id === l.lineId);
          const u = old ? uiUnit(old.unit) : "";
          return (
            <FormSection
              key={l.lineId}
              title={`${uiText("还价条目 ·")} ${old ? old.style : l.lineId}`}
              description={old ? maskText(old.name) + " · " + maskText(old.specification) : uiText("原报价条目不可用")}
            >
              <Facts
                items={[
                  {
                    label: "原报价单价 / 数量",
                    value: old
                      ? old.price +
                        " " +
                        r.target.currency +
                        "/" +
                        u +
                        " · " +
                        old.qty +
                        " " +
                        u
                      : uiText("原报价条目不可用"),
                  },
                  {
                    label: "客户提出单价",
                    value: l.price
                      ? l.price + " " + r.target.currency + "/" + u
                      : uiText("未提出价格"),
                  },
                  {
                    label: "客户提出数量",
                    value: l.quantity
                      ? l.quantity + " " + u
                      : uiText("未提出数量"),
                  },
                  {
                    label: "条目变更条件",
                    value: maskText(l.conditions) || uiText("未额外说明"),
                  },
                ]}
              />
            </FormSection>
          );
        })}
        <p className="mist-note">{uiText("客户表述不等于已成交；主线接受、改价版本、审批、对客交付和转单另行确认，不由反馈自动执行。")}</p>
      </div>
    </Card>
  );
}
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

export function QuotationFeedbackPage() {
  const w = useMistWorkspace(),
    session = useMistSession(),
    { route, go } = useNav(),
    scope = useRouteScope();
  const q = w.state?.market.quotations.find((x) => x.id === route.id),
    records = q?.feedback || [],
    correctionId = route.section?.startsWith("feedback-correct:")
      ? route.section.slice("feedback-correct:".length)
      : "",
    old = records.find((x) => x.id === correctionId),
    editing = route.section === "feedback-new" || !!correctionId;
  const initial = (): QuoteFeedbackInput =>
    old
      ? {
          ...JSON.parse(JSON.stringify(old.input)),
          correctionOfId: old.id,
          correctionReason: "",
        }
      : {
          kind: "" as QuoteFeedbackInput["kind"],
          receivedOn: "",
          channel: "",
          contact: "",
          evidence: "",
          reasonOrigin: "" as QuoteFeedbackInput["reasonOrigin"],
          reasons: [],
          reasonDetail: "",
          nextAction: "",
          followUpOn: "",
          requestedTerms: "",
          lines: [],
          fileIds: [],
          correctionOfId: "",
          correctionReason: "",
        };
  const [input, setInput] = useRouteDraft(initial),
    [step, setStep] = useRouteDraft(0),
    [target, setTarget] = useRouteDraft(() => (q ? quotationFeedbackTarget(q) : "")),
    [hydrated, setHydrated] = useRouteDraft(() => Boolean(q && (!correctionId || old))),
    [failure, setFailure] = useRouteDraft(""),
    [busy, setBusy] = useRouteDraft(false);
  const [initialSnapshot, setInitialSnapshot] = useRouteDraft<string | null>(null);
  // Cold deep-link / refresh: hydrate target and correction draft once q (and old) first arrives.
  React.useLayoutEffect(() => {
    if (hydrated || !q || (correctionId && !old)) return;
    const nextInput = initial();
    setInput(nextInput);
    setStep(0);
    setTarget(quotationFeedbackTarget(q));
    setFailure("");
    setInitialSnapshot(editing ? stableJson(nextInput) : null);
    setHydrated(true);
  }, [hydrated, q, correctionId, old, editing]);
  const stepRef=useEditorStepFocus(step);
  const lock = React.useRef(false),
    lockOwner = React.useRef<symbol | null>(null),
    key = `${session.sessionKey || session.user?.id || ''}\0${w.workspace?.id ?? ''}`,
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
  const locale = useInterfaceLanguage();
  const [uploading, setUploading] = React.useState(false);
  const canReadCustomers = session.hasPermission("relations:read");
  const canReadSuppliers = session.hasPermission("suppliers:read");
  const hiddenNames = React.useMemo(
    () => (w.state ? collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskText = React.useCallback(
    (raw?: string) => (raw && hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : (raw || "")),
    [hiddenNames],
  );
  const outOfScope = Boolean(
    q && w.state && isQuotationWriteOutOfScope(q, w.state, w.workspace?.access, session.user?.id || ""),
  );
  const can = session.hasPermission("quotations:write") && !outOfScope,
    frozen = q?.status === "Draft" || q?.status === "Voided",
    canCorrectAccess = !correctionId || canReadCustomers,
    disabled = busy || uploading || w.saving || w.loading || !!w.pending || !!w.pendingCreate || !can || frozen || !canCorrectAccess;
  const canRef = React.useRef(can);
  canRef.current = can;
  const canReadCustomersRef = React.useRef(canReadCustomers);
  canReadCustomersRef.current = canReadCustomers;
  const frozenRef = React.useRef(frozen);
  frozenRef.current = frozen;
  const isEditing = Boolean(q && (!correctionId || old) && editing && can && !frozen && canCorrectAccess);
  const currentSnapshot = React.useMemo(() => stableJson(input), [input]);
  React.useLayoutEffect(() => {
    if (isEditing && initialSnapshot === null) {
      setInitialSnapshot(currentSnapshot);
    }
  }, [isEditing, initialSnapshot, currentSnapshot, setInitialSnapshot]);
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
  const patch = <K extends keyof QuoteFeedbackInput>(
    field: K,
    value: QuoteFeedbackInput[K],
  ) => {
    setInput((x) => ({ ...x, [field]: value }));
    setFailure("");
  };
  const back = () => unsaved.guard(() => go("quotations", route.id, { detail: "full" })),
    history = () => go("quotations", route.id, { section: "feedback" });
  const prevEditAuthRef = React.useRef({ can, canCorrectAccess });
  React.useEffect(() => {
    const prev = prevEditAuthRef.current;
    prevEditAuthRef.current = { can, canCorrectAccess };
    if (editing && !busy && !w.saving && !lock.current && ((prev.can && !can) || (prev.canCorrectAccess && !canCorrectAccess))) {
      if (dirtyRef.current) unsaved.release();
      setInitialSnapshot(null);
      history();
    }
  }, [editing, can, canCorrectAccess, busy, w.saving]);
  const current = () => scope.isCurrent() && activeKey.current === key;
  const validate = () => {
    if (!q) throw Error("准确报价不存在");
    return validateQuoteFeedback(input, q, marketBusinessDate(businessNow()));
  };
  const save = async () => {
    if (disabled || lock.current || !q || !scope.isCurrent()) return;
    if (!canRef.current || frozenRef.current || (correctionId && !canReadCustomersRef.current)) {
      setFailure("当前账号没有该反馈操作权限");
      return;
    }
    let token: symbol | null = null;
    let released = false;
    const boundKey = key;
    const boundScopeEpoch = scopeEpochRef.current;
    const isActive = () =>
      current() && activeKey.current === boundKey && scopeEpochRef.current === boundScopeEpoch && (!token || lockOwner.current === token);
    try {
      const normalized = validate();
      if (target !== quotationFeedbackTarget(q))
        throw Error("报价或反馈已变化，请重新打开准确版本后核对");
      token = Symbol();
      lockOwner.current = token;
      lock.current = true;
      setBusy(true);
      setFailure("");
      const liveRev = resolveRevision(renderedRevisionRef.current);
      const baseLocked = lockedRevisionRef.current;
      const expectedRevision = dirtyRef.current
        ? (baseLocked !== undefined && selfUploadStepsRef.current > 0 && liveRev === baseLocked + selfUploadStepsRef.current ? liveRev : baseLocked)
        : liveRev;
      if (dirtyRef.current) {
        released = true;
        unsaved.release();
      }
      const command = {
        type: "market.quotation.feedback.add" as const,
        payload: {
          quotationId: q.id,
          expectedTarget: target,
          input: normalized,
        },
      };
      const r = expectedRevision !== undefined
        ? await w.run(command, { expectedRevision })
        : await w.run(command);
      recordReceipt(expectedRevision, r, boundKey, boundScopeEpoch);
      if (r.result.id !== q.id || !r.result.feedbackId)
        throw Error("回执缺少准确反馈记录，请核对原请求");
      if (isActive()) {
        lockedRevisionRef.current = undefined;
        selfUploadStepsRef.current = 0;
        wasDirtyRef.current = false;
        setInitialSnapshot(null);
        history();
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
        const msg = e instanceof Error ? e.message : "反馈未保存";
        if (!(e as { mistPendingCommand?: unknown })?.mistPendingCommand) w.dismissError?.(msg);
        setFailure(msg);
      }
    } finally {
      if (token && lockOwner.current === token) {
        lockOwner.current = null;
        lock.current = false;
        if (current() && activeKey.current === boundKey && scopeEpochRef.current === boundScopeEpoch) {
          setBusy(false);
        }
      }
    }
  };
  const intent = w.pending?.command,
    canRecover =
      intent?.type === "market.quotation.feedback.add" &&
      intent.payload.quotationId === q?.id;
  const recover = async () => {
    if (busy || w.saving || lock.current || !canRecover || !scope.isCurrent())
      return;
    const token = Symbol();
    const boundKey = key;
    const boundScopeEpoch = scopeEpochRef.current;
    const released = dirtyRef.current;
    const isActive = () =>
      current() && activeKey.current === boundKey && scopeEpochRef.current === boundScopeEpoch && lockOwner.current === token;
    lockOwner.current = token;
    lock.current = true;
    setBusy(true);
    setFailure("");
    if (released) unsaved.release();
    const pendingExpectedRevision = validRevision(w.pending?.expectedRevision) ?? (released ? lockedRevisionRef.current : undefined);
    try {
      const r = await w.recover();
      if (r) recordReceipt(pendingExpectedRevision, r, boundKey, boundScopeEpoch);
      if (!r || r.result.id !== q?.id || !r.result.feedbackId)
        throw Error("原请求仍待核对或回执不属于当前报价");
      if (isActive()) {
        lockedRevisionRef.current = undefined;
        selfUploadStepsRef.current = 0;
        wasDirtyRef.current = false;
        setInitialSnapshot(null);
        history();
      }
    } catch (e) {
      if (isActive()) {
        if (released) unsaved.restore();
        setFailure(e instanceof Error ? e.message : "核对未完成");
      }
    } finally {
      if (lockOwner.current === token) {
        lockOwner.current = null;
        lock.current = false;
        if (current() && activeKey.current === boundKey && scopeEpochRef.current === boundScopeEpoch) {
          setBusy(false);
        }
      }
    }
  };
  const retry = async () => {
    try {
      await w.refresh();
    } catch (e) {
      if (current()) setFailure(e instanceof Error ? e.message : "读取失败");
    }
  };
  if (!q || (correctionId && !old))
    return (
      <MistPage>
        <PageHeader title={uiText("报价客户反馈")} />
        {w.error && (
          <FailureNotice title={"读取失败"} detail={w.error} retry={() => void retry()} retryLabel="重试读取" />
        )}
        <EmptyState
          title={uiText(w.loading ? "正在读取准确报价" : !w.state ? "报价资料未读取" : "未找到指定报价或被更正反馈")}
          action={<Button onClick={back}>{uiText("返回报价")}</Button>}
        />
      </MistPage>
    );
  const text = (
    field: keyof QuoteFeedbackInput,
    label: string,
    required = true,
    area = false,
    hint?: string,
  ) => (
    <Field label={uiText(label)} required={required} full={area} hint={uiText(hint)}>
      {area ? (
        <TextArea
          aria-label={uiText(label)}
          value={String(input[field])}
          disabled={disabled}
          onChange={(e) => patch(field, e.target.value as never)}
        />
      ) : (
        <TextInput
          aria-label={uiText(label)}
          value={String(input[field])}
          disabled={disabled}
          onChange={(e) => patch(field, e.target.value as never)}
        />
      )}
    </Field>
  );
  const toggleReason = (id: QuoteFeedbackReason, value: boolean) =>
    patch(
      "reasons",
      value ? [...input.reasons, id] : input.reasons.filter((x) => x !== id),
    );
  const next = () => {
    try {
      if (step === 0) {
        validateQuoteFeedback(
          {
            ...input,
            reasonOrigin: "unknown",
            reasons: ["unknown"],
            reasonDetail: "本步仅核验事实，原因尚未登记",
            nextAction: "下一步明确",
            lines: input.kind === "counteroffer" ? input.lines : [],
            requestedTerms:
              input.kind === "counteroffer"
                ? input.requestedTerms || "本步待录入还价条件"
                : "",
          },
          q,
          marketBusinessDate(businessNow()),
        );
      } else validate();
      setFailure("");
      setStep(step + 1);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "请补齐本步事实");
    }
  };
  return (
    <MistPage>
      <Button icon={ArrowLeft} onClick={back}>{uiText("返回报价")}</Button>
      <PageHeader
        eyebrow={<Mono preserve>{q.code + " · V" + (q.revision || 1)}</Mono>}
        title={
          uiText(editing
            ? correctionId
              ? "追加反馈更正"
              : "登记客户反馈"
            : "报价客户反馈")
        }
        actions={
          !editing && can && !frozen ? (
            <Button
              onClick={() =>
                go("quotations", q.id, { section: "feedback-new" })
              }
            >{uiText("登记反馈")}</Button>
          ) : undefined
        }
      />
      {w.error && (
        <FailureNotice title={"读取失败"} detail={w.error} retry={() => void retry()} retryLabel="重试读取" />
      )}
      {failure && (
        <FailureNotice title={"反馈未完成"} detail={failure} />
      )}
      {w.pending && !w.saving && (
        <Banner
          tone="warn"
          title={uiText("原请求待核对")}
          actions={
            canRecover ? (
              <Button disabled={busy} onClick={() => void recover()}>{uiText("核对原请求")}</Button>
            ) : undefined
          }
        >
          {uiText(canRecover
            ? "核对同一原请求，不再追加第二条。"
            : "请在原业务核对待处理请求后再登记反馈。")}
        </Banner>
      )}
      {(!can || frozen) && (
        <Banner variant="status" title={uiText(!can ? "只读查看" : q?.status === "Voided" ? "报价已作废" : "尚未登记报价已发送")}>
          {uiText(!can
            ? "没有报价写权限，可查看原反馈。"
            : q?.status === "Voided"
              ? "已作废报价仅保留历史记录，不能继续登记或更正客户反馈。"
              : "先完成报价主线交付登记；不为未发送的草稿补造客户反馈。")}
        </Banner>
      )}
      {editing && can && !frozen ? (
        <div ref={stepRef} className="mist-wizard" role="group" aria-label={`${ui`第 ${step + 1} 步，共 ${3} 步`} · ${uiText(['反馈事实与来源','原因、还价与跟进','核对并追加'][step])}`} tabIndex={-1}>
          <VerticalSteps
            current={String(step)}
            onSelect={(v) => {
              if (Number(v) <= step) setStep(Number(v));
            }}
            steps={[
              { id: "0", label: "反馈事实与来源" },
              { id: "1", label: "原因、还价与跟进" },
              { id: "2", label: "核对并追加" },
            ]}
          />
          <Card>
            {step === 0 ? (
              <FormSection title={uiText("准确版本的客户反馈")}>
                <FormGrid>
                  <Field label={uiText("反馈类型")} required>
                    <Select
                      aria-label={uiText("反馈类型")}
                      disabled={disabled}
                      value={input.kind}
                      options={[
                        { value: "", label: "选择本次反馈类型" },
                        ...Object.entries(QUOTE_FEEDBACK_KINDS).map(
                          ([value, label]) => ({ value, label }),
                        ),
                      ]}
                      onChange={(e) =>
                        setInput((x) => ({
                          ...x,
                          kind: e.target.value as QuoteFeedbackInput["kind"],
                          lines: [],
                          requestedTerms: "",
                        }))
                      }
                    />
                  </Field>
                  {text(
                    "receivedOn",
                    "反馈发生日期",
                    true,
                    false,
                    "YYYY-MM-DD；不自动填系统日期或允许未来事实。",
                  )}
                  <Field label={uiText("反馈渠道")} required>
                    <OptionInput
                      ariaLabel="反馈渠道"
                      options={FEEDBACK_CHANNELS}
                      value={String(input.channel)}
                      disabled={disabled}
                      onChange={(value) => patch("channel", value as never)}
                    />
                  </Field>
                  {text("contact", "反馈人及身份")}
                  {text(
                    "evidence",
                    "反馈事实与来源",
                    true,
                    true,
                    "记录客户表述及实际凭据位置，不将分析当原话。",
                  )}
                  <div
                    className="mist-field"
                    data-full
                    role="group"
                    aria-label={uiText("反馈凭据附件")}
                  >
                    <span className="mist-field-label">{uiText("反馈凭据附件")}</span>
                    <DraftFiles
                      ids={input.fileIds}
                      disabled={busy || w.saving || w.loading || !!w.pending || !!w.pendingCreate || !can || frozen}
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
                      hint={uiText("上传客户反馈的原始凭据")}
                      onChange={(ids) => patch("fileIds", ids)}
                    />
                    <span className="mist-field-hint">{uiText("上传客户回复邮件、聊天截图等；不传时按人工登记依据保存。")}</span>
                  </div>
                  {correctionId &&
                    text("correctionReason", "更正原因", true, true)}
                </FormGrid>
              </FormSection>
            ) : step === 1 ? (
              <>
                <FormSection title={uiText("原因来源与下一步")}>
                  <FormGrid>
                    <Field label={uiText("原因来源")} required>
                      <Select
                        aria-label={uiText("原因来源")}
                        disabled={disabled}
                        value={input.reasonOrigin}
                        options={[
                          { value: "", label: "明确原因来源" },
                          ...Object.entries(origins).map(([value, label]) => ({
                            value,
                            label,
                          })),
                        ]}
                        onChange={(e) =>
                          setInput((x) => ({
                            ...x,
                            reasonOrigin: e.target
                              .value as QuoteFeedbackInput["reasonOrigin"],
                            reasons:
                              e.target.value === "unknown" ? ["unknown"] : [],
                          }))
                        }
                      />
                    </Field>
                    <Field label={uiText("原因分类")} full required>
                      {input.reasonOrigin === "unknown" ? (
                        <p className="mist-note">{uiText("已明确记录未知，不推断为价格问题。")}</p>
                      ) : (
                        <div className="mist-row" style={{ flexWrap: "wrap" }}>
                          {Object.entries(QUOTE_FEEDBACK_REASONS)
                            .filter(([id]) => id !== "unknown")
                            .map(([id, label]) => (
                              <Checkbox
                                key={id}
                                label={uiText(label)}
                                disabled={disabled || !input.reasonOrigin}
                                checked={input.reasons.includes(
                                  id as QuoteFeedbackReason,
                                )}
                                onChange={(v) =>
                                  toggleReason(id as QuoteFeedbackReason, v)
                                }
                              />
                            ))}
                        </div>
                      )}
                    </Field>
                    {text("reasonDetail", "原因说明与已知范围", true, true)}
                    {text(
                      "nextAction",
                      "下一步动作",
                      true,
                      true,
                      "记录计划，不代为发送消息、创建任务或执行降价。",
                    )}
                    {text(
                      "followUpOn",
                      "下次跟进日期",
                      false,
                      false,
                      "可留空；不自动创建提醒或任务。",
                    )}
                  </FormGrid>
                </FormSection>
                {input.kind === "counteroffer" && (
                  <FormSection
                    title={uiText("客户提出的还价与条件")}
                    description={uiText("空价格表示客户未提出价格；跨币种 / 单位的请求写入条件。")}
                  >
                    {q.lines.map((line, lineIndex) => {
                      const r = input.lines.find((x) => x.lineId === line.id);
                      const unit = uiUnit(line.unit);
                      return (
                        <div className="mist-card-body mist-col" key={line.id}>
                          <Checkbox
                            label={
                              `${uiText("记录还价 ·")} ${line.style} · ${line.name}`
                            }
                            preserveLabel
                            disabled={disabled}
                            checked={!!r}
                            onChange={(v) =>
                              patch(
                                "lines",
                                v
                                  ? [
                                      ...input.lines,
                                      {
                                        lineId: line.id,
                                        price: "",
                                        quantity: "",
                                        conditions: "",
                                      },
                                    ]
                                  : input.lines.filter(
                                      (x) => x.lineId !== line.id,
                                    ),
                              )
                            }
                          />
                          <p className="mist-note">{uiText("原报价：")}{line.qty}{unit ? ` ${unit}` : ""} × {line.price} {q.currency} · {line.specification}
                          </p>
                          {r && (
                            <FormGrid>
                              {(
                                ["price", "quantity", "conditions"] as const
                              ).map((field, i) => (
                                <Field
                                  key={field}
                                  label={
                                    i === 0
                                      ? `${uiText("客户提出单价")} ${unit ? `${q.currency}/${unit}` : q.currency}`
                                      : i === 1
                                        ? (unit ? `${uiText("客户提出数量")} ${unit}` : uiText("客户提出数量"))
                                        : uiText("条目变更条件")
                                  }
                                >
                                  <TextInput
                                    aria-label={ui`条目${lineIndex + 1}${uiText(
                                      [
                                        "客户提出单价",
                                        "客户提出数量",
                                        "变更条件",
                                      ][i],
                                    )}`}
                                    value={r[field]}
                                    disabled={disabled}
                                    onChange={(e) =>
                                      patch(
                                        "lines",
                                        input.lines.map((x) =>
                                          x.lineId === line.id
                                            ? { ...x, [field]: e.target.value }
                                            : x,
                                        ),
                                      )
                                    }
                                  />
                                </Field>
                              ))}
                            </FormGrid>
                          )}
                        </div>
                      );
                    })}
                    {text("requestedTerms", "客户提出整体条件", false, true)}
                  </FormSection>
                )}
              </>
            ) : (
              <>
                <CardHeader title={uiText("核对本次反馈")} />
                <div className="mist-card-body mist-col">
                  <Facts
                    items={[
                      {
                        label: "反馈类型",
                        value: uiText(QUOTE_FEEDBACK_KINDS[input.kind]),
                      },
                      {
                        label: "发生日期 / 渠道",
                        value: input.receivedOn + " / " + uiText(input.channel),
                      },
                      { label: "反馈人", value: input.contact },
                      { label: "原因来源", value: uiText(origins[input.reasonOrigin]) },
                      {
                        label: "原因分类",
                        value: input.reasons
                          .map((x) => uiText(QUOTE_FEEDBACK_REASONS[x]))
                          .join(" / "),
                      },
                      {
                        label: "准确报价",
                        value: q.code + " · " + q.currency + " " + q.total,
                      },
                    ]}
                  />
                  <KeyValue
                    items={[
                      { label: "反馈事实", value: input.evidence },
                      { label: "原因说明", value: input.reasonDetail },
                      { label: "下一步动作", value: input.nextAction },
                      {
                        label: "下次跟进",
                        value: input.followUpOn || uiText("未安排"),
                      },
                      {
                        label: "整体变更条件",
                        value: input.requestedTerms || uiText("未提出变更"),
                      },
                      ...input.lines.map((l) => {
                        const line = q.lines.find((x) => x.id === l.lineId);
                        const unit = line ? uiUnit(line.unit) : "";
                        return {
                          label: `${line ? line.style : l.lineId} ${uiText("还价")}`,
                          preserveLabel: true,
                          value:
                            (l.price
                              ? l.price + " " + q.currency + (unit ? "/" + unit : "")
                              : uiText("未提出单价")) +
                            " · " +
                            (l.quantity
                              ? l.quantity + (unit ? " " + unit : "")
                              : uiText("未提出数量")) +
                            " · " +
                            (l.conditions || uiText("无额外条件")),
                        };
                      }),
                      ...(correctionId
                        ? [
                            {
                              label: "更正原记录",
                              value:
                                correctionId + " · " + input.correctionReason,
                            },
                          ]
                        : []),
                    ]}
                  />
                  <Banner tone="warn" title={uiText("仅追加反馈，不改写业务结果")}>{uiText("不改售价、报价状态、审批或订单；客户表示接受仍需在报价主线核实确认，跟进计划不自动成为任务。保存后原记录保留，更正另追加。")}</Banner>
                </div>
              </>
            )}
            <FormFooter>
              <span className="mist-note">{locale === "en-US" ? `Step ${step + 1} of 3` : `第 ${step + 1} 步，共 3 步`}</span>
              <span className="mist-spacer" />
              {step > 0 && (
                <Button disabled={disabled} onClick={() => setStep(step - 1)}>{uiText("上一步")}</Button>
              )}
              {step < 2 ? (
                <Button variant="primary" disabled={disabled} onClick={next}>{uiText("下一步")}</Button>
              ) : (
                <Button
                  variant="primary"
                  disabled={disabled}
                  loading={busy}
                  onClick={() => void save()}
                >{uiText("确认追加反馈")}</Button>
              )}
            </FormFooter>
          </Card>
        </div>
      ) : editing ? (
        <EmptyState
          title={uiText("本版本不可追加反馈")}
          action={<Button onClick={history}>{uiText("查看反馈历史")}</Button>}
        />
      ) : records.length ? (
        <div className="mist-col">
          {[...records].reverse().map((r) => (
            <Record
              key={r.id}
              r={r}
              corrected={records.some((x) => x.input.correctionOfId === r.id)}
              canCorrect={can && !frozen && !w.pending && !w.pendingCreate && !w.saving}
              canReadCustomers={canReadCustomers}
              maskText={maskText}
              onCorrect={() =>
                go("quotations", q.id, { section: "feedback-correct:" + r.id })
              }
              onRevise={
                q.status === "Sent"
                && !w.state?.market.quotations.some((x) => x.status !== "Voided" && (x.previousId === q.id || ((x.rootId || x.id) === (q.rootId || q.id) && (x.revision || 1) > (q.revision || 1))))
                && !(w.state?.market?.relations || []).some((rel) => rel.customerId === q.customerId && rel.status === "archived")
                && !(w.state && relationHoldReason(w.state, { customerId: q.customerId }, !canReadCustomers))
                  ? () => go("quotations", q.id, { section: "revise-from:" + r.id })
                  : undefined
              }
            />
          ))}
        </div>
      ) : (
        <EmptyState
          title={uiText("尚无结构化客户反馈")}
        />
      )}
      {!editing && records.length > 0 && (
        <Button
          icon={Download}
          onClick={() =>
            downloadModuleCsv(
              q.code + "-客户反馈.csv",
              [
                "记录",
                "报价版本",
                "发生日期",
                "反馈类型",
                "原因来源",
                "原因",
                "原话与来源",
                "原因说明",
                "下一步",
                "跟进日期",
                "被更正记录",
                "是否已被更正",
                "币种",
                "原报价条目",
                "客户提出条目条件",
                "客户提出整体条件",
              ],
              records.map((r) => [
                r.id,
                r.target.code,
                r.input.receivedOn,
                QUOTE_FEEDBACK_KINDS[r.input.kind],
                origins[r.input.reasonOrigin],
                r.input.reasons.map((x) => QUOTE_FEEDBACK_REASONS[x]).join("/"),
                maskText(r.input.evidence),
                maskText(r.input.reasonDetail),
                maskText(r.input.nextAction),
                r.input.followUpOn,
                r.input.correctionOfId,
                records.some((x) => x.input.correctionOfId === r.id)
                  ? "是"
                  : "否",
                r.target.currency,
                r.target.lines
                  .map(
                    (x) =>
                      x.id +
                      " · " +
                      maskText(x.style) +
                      " · " +
                      maskText(x.specification) +
                      " · " +
                      x.qty +
                      " " +
                      x.unit +
                      " × " +
                      x.price,
                  )
                  .join("；"),
                r.input.lines
                  .map(
                    (x) =>
                      x.lineId +
                      " · 单价 " +
                      (x.price || "未提出") +
                      " · 数量 " +
                      (x.quantity || "未提出") +
                      " · " +
                      maskText(x.conditions),
                  )
                  .join("；"),
                maskText(r.input.requestedTerms),
              ]),
            )
          }
        >{uiText("导出本版反馈")}</Button>
      )}
      {unsaved.dialog}
    </MistPage>
  );
}
