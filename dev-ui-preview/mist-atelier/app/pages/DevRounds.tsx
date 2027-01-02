import { uiText, ui, uiUnit } from '../../../../services/interfaceLanguage';
/** BB-DEV-2：开发轮次（共同要求、参考版本、参与工厂、目标日期）与固定工厂字母；BB-DEV-3：分步开新一轮、逐厂任务与共同要求同步。 */
import React from 'react';
import { FileText, Layers, Pencil, Plus, RefreshCw } from 'lucide-react';
import { Banner, Button, Card, CardHeader, Checkbox, Dialog, Field, FormGrid, Mono, Pill, Stepper, TextArea, TextInput, UploadZone } from '../../../../components/mist';
import type { MistDev, MistRound, MistState, MistVersion } from '../../../../server/src/shared/mistWorkspace';
import { caseFactoryLetters, defaultFactoryTask, developmentClosure, developmentRoundBlocker, duplicateRoundFactories, developmentRoundViews, factoryLetterAt, factoryTaskError, factoryTaskSync, factoryTaskSyncBlocker, nextRoundNumber, nextPhysicalVersionNumber, roundVersionLabel, type FactoryTaskInput } from '../../../../server/src/shared/mistDevelopmentRounds';
import { developmentDomain } from '../../../../server/src/shared/mistDevelopmentDomain';
import { withPrimaryImage } from '../../../../server/src/shared/mistPrimaryImage';
import { ImageRoleTag, imageRole, imageUploadTitle } from './modules/PrimaryImage';
import { versionTimelineStatus } from '../../../../server/src/shared/mistDevelopmentCompare';
import { FileName } from '../runtime/files';
import { OptionInput } from './OptionInput';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { DevSampleModeChoice, DevStageChainEditor, emptyStagePlan } from './DevStageChain';
import { devStageChainText, devStagePlanError, type DevStagePlan } from '../../../../server/src/shared/mistDevelopmentStages';
import { stableJson } from '../../../../server/src/shared/stableJson';
import { isServiceSupplier, productionSupplierUnavailableReason, supplierBusinessDay } from '../../../../server/src/shared/mistSupplierStatus';
import { relationHoldReason, supplierRelationArchivedReason } from '../../../../server/src/shared/mistRelationHold';
import { businessNow } from '../runtime/businessClock';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { useOptionalMistSession } from '../runtime/auth';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';
import { FABRIC_SAMPLE_FORMS, GARMENT_SAMPLE_FORMS, SAMPLE_UNITS, sampleFormUnit, sampleUnitAllowsDecimal, sampleUnitsFor } from '../runtime/tradeOptions';

export type NewRoundInput = { factories: string[]; requirements: string; fileIds: string[]; referenceVersionIds: string[]; targetDate: string; resampleFromVersionId?: string; factoryTasks?: FactoryTaskInput[]; stages?: DevStagePlan[] };
const newRoundSnapshot = (form: NewRoundInput, tasks: FactoryTaskInput[]) =>
  stableJson({
    factories: [...form.factories].sort(),
    requirements: form.requirements,
    fileIds: form.fileIds,
    referenceVersionIds: [...form.referenceVersionIds].sort(),
    targetDate: form.targetDate,
    resampleFromVersionId: form.resampleFromVersionId ?? '',
    stages: form.stages ?? null,
    tasks: [...tasks].sort((a, b) => a.factory.localeCompare(b.factory)),
  });
export const NEW_ROUND_STEPS = ['参考版本', '参与工厂', '共同要求', '逐厂要求'] as const;

/** 版本 QC 标记：有保留通过显示“需关注”，不通过及其处理结果分别标出。 */
export function versionQcFlag(version: Pick<MistVersion, 'qc' | 'qcDecision' | 'qcHistory'>): { tone: 'warn' | 'bad' | 'neutral'; label: string } | null {
  if (version.qcDecision?.kind === 'abandon') return { tone: 'bad', label: '不采用' };
  if (version.qcDecision?.kind === 'resample') return { tone: 'neutral', label: '已重新打样' };
  if (version.qc?.result === 'reject') return { tone: 'bad', label: 'QC 不通过' };
  if (version.qc?.result === 'conditional') return { tone: 'warn', label: '需关注' };
  if (!version.qc && version.qcHistory?.length) return { tone: 'warn', label: '整改待复检' };
  return null;
}
/** 工厂选项：id 为供应商 ID（稳定引用），name 为供应商当前名称。 */
type FactoryOption = { id: string; name: string; historical: boolean; unavailable: boolean };
/** 供应商 ID → 当前名称（用于展示与提示）。 */
export const factoryLabel = (state: MistState | undefined, id: string) => state?.market?.suppliers.find(s => s.id === id)?.name || id;

/** 预览：本轮将生成的版本号（已参与工厂沿用原字母，新工厂取下一个未用字母）。 */
export function previewRoundLabels(state: MistState, dev: MistDev, factories: string[]): string[] {
  const letters = caseFactoryLetters(state, dev), used = new Set(Object.values(letters)), round = nextRoundNumber(state, dev);
  return factories.map(factory => {
    if (!letters[factory]) { let index = 0; while (used.has(factoryLetterAt(index))) index++; letters[factory] = factoryLetterAt(index); used.add(letters[factory]); }
    return roundVersionLabel(round, letters[factory],nextPhysicalVersionNumber(state,dev,letters[factory]));
  });
}
/** 分步校验：返回第 step 步（0 起）之前及本步的第一个问题；不传 step 时校验全部。 */
export function newRoundError(input: NewRoundInput, dev?: MistDev, step = NEW_ROUND_STEPS.length - 1, nameOf: (id: string) => string = id => id): string | null {
  if (step >= 1 && input.stages) {
    const problem = input.stages.some(row => !row.factoryId) ? '请为每道工序选择工厂' : devStagePlanError(input.stages);
    if (problem) return problem;
  } else if (step >= 1) {
    if (!input.factories.length) return '请至少选择一家参与工厂';
    const duplicated = duplicateRoundFactories(input.factories);
    if (duplicated.length) return `同一轮内工厂不能重复：${duplicated.map(nameOf).join('、')}`;
  }
  if (step >= 2) {
    if (!input.requirements.trim()) return '请填写本轮共同要求';
    if (!isCalendarDay((input.targetDate || '').trim())) return '请填写本轮目标日期';
  }
  if (step >= 3 && dev) for (const task of input.factoryTasks || []) {
    if (!isCalendarDay((task.dueDate || '').trim())) return `${nameOf(task.factory)} 要求日期须为有效日期（YYYY-MM-DD）`;
    const error = factoryTaskError(dev, { ...task, factory: nameOf(task.factory) });
    if (error) return error;
  }
  return null;
}
/** 本轮各工厂任务：已填写的沿用，未填写的按开发案计划样品与本轮目标日期。 */
export function roundTasks(dev: MistDev, form: Pick<NewRoundInput, 'factories' | 'targetDate' | 'stages'>, edited: Record<string, FactoryTaskInput>): FactoryTaskInput[] {
  // A staged round sends the sample task only to the last mill.
  const outputs = form.stages?.length ? [form.stages[form.stages.length - 1].factoryId].filter(Boolean) : form.factories;
  return outputs.map(factory => edited[factory] || defaultFactoryTask(dev, factory, form.targetDate));
}
const taskSummary = (task: NonNullable<MistVersion['task']>) => `${uiText(task.sampleForm)} ${task.sampleQuantity} ${uiUnit(task.sampleUnit)} · ${uiText('要求')} ${task.dueDate}`;

/** BB-DEV-11 轮次时间线：一轮一行，横排该轮各工厂版本卡（状态只来自已记录事实）；点卡片打开准确版本详情，勾选加入同案对比。 */
export function DevRoundsCard({ state, dev, versionId, busy, writeLocked, canReadSuppliers = true, onSelect, onCreate, onEditRequirements, onSync, compareIds = [], onToggleCompare, onCompare, onClearCompare }: { state: MistState; dev: MistDev; versionId?: string; busy: boolean; writeLocked?: boolean; canReadSuppliers?: boolean; onSelect: (id: string) => void; onCreate?: () => void; onEditRequirements?: (round: MistRound) => void; onSync?: (version: MistVersion) => void; compareIds?: string[]; onToggleCompare?: (id: string, checked: boolean) => void; onCompare?: () => void; onClearCompare?: () => void }) {
  const session = useOptionalMistSession();
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const hiddenRoundNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskRoundText = (raw?: string | null) => (raw && hiddenRoundNames.length ? replaceHiddenCounterpartyNames(raw, hiddenRoundNames) : (raw || ''));
  const roundHasHidden = (raw?: string | null) =>
    Boolean(raw && hiddenRoundNames.length && replaceHiddenCounterpartyNames(raw, hiddenRoundNames, '__HIDDEN__') !== raw);
  const actionLocked = busy || Boolean(writeLocked);
  const closure = developmentClosure(state, dev), editBlocker = closure ? `开发案${closure.label}，不能再改共同要求` : null;
  const views = developmentRoundViews(state, dev), letters = caseFactoryLetters(state, dev);
  const label = (id: string) => state.versions.find(version => version.id === id)?.label || '已不可见版本';
  const maskFactory = (raw?: string) => (!canReadSuppliers ? uiText('已隐藏') : maskRoundText(raw));
  return <Card id="mist-dev-rounds">
    <CardHeader title={uiText("开发轮次")} sub={Object.keys(letters).length ? `${Object.entries(letters).map(([factory, letter]) => `${letter} ${canReadSuppliers ? maskRoundText(factoryLabel(state, factory)) : uiText('已隐藏')}`).join(' · ')}` : uiText('尚无参与工厂')} preserveSub tools={onCreate ? (blocker => <><Button size="sm" icon={Plus} disabled={actionLocked || !!blocker} title={uiText(blocker || undefined)} onClick={onCreate}>{uiText("开新一轮")}</Button>{blocker && <span className="mist-note">{uiText(blocker)}</span>}</>)(developmentRoundBlocker(state, dev)) : undefined} />
    {views.length ? views.map(view => <div key={view.number} className="mist-section" style={{ padding: '10px 22px' }} data-round={view.number}>
      <div className="mist-row mist-rtl-head"><Pill tone={view.round ? 'accent' : 'neutral'}>{uiText(view.number ? `R${view.number}` : '未编号')}</Pill>
        <span className="mist-muted" style={{ fontSize: 12.5 }}>{ui`${view.versions.length} 个版本 · `}{uiText(view.round ? `目标 ${view.round.targetDate}${view.round.referenceVersionIds.length ? ` · 参考 ${view.round.referenceVersionIds.map(label).join('、')}` : ''}${view.round.fileIds.length ? ` · 附件 ${view.round.fileIds.length}` : ''}` : '历史记录 · 按原版本号只读展示')}</span></div>
      {view.round && <p className="mist-sub" style={{ fontSize: 13, margin: '6px 0', whiteSpace: 'pre-wrap' }}>{maskRoundText(view.round.requirements)}</p>}
      {view.round && onEditRequirements && (() => {
        const reqHidden = roundHasHidden(view.round.requirements);
        const reqBlocker = editBlocker || (reqHidden ? '当前账号无权查看本轮要求包含的保密信息，暂不可编辑' : null);
        return <div className="mist-row" style={{ margin: '0 0 6px' }}><Button size="sm" variant="quiet" icon={Pencil} disabled={actionLocked || !!reqBlocker} title={uiText(reqBlocker || undefined)} onClick={() => { if (!reqHidden) onEditRequirements(view.round!); }}>{uiText("修改共同要求")}</Button>{editBlocker && <span className="mist-note">{uiText(editBlocker)}</span>}</div>;
      })()}
      <div className="mist-rtl-row" role="list" aria-label={ui`第 ${view.number} 轮版本`}>{view.versions.map(version => {
        const status = versionTimelineStatus(version, state), current = versionId === version.id;
        const versionFactoryDisplay = version.stages
          ? version.stages.map(stage => maskFactory(stage.factory)).join(' → ')
          : (version.factory ? maskFactory(version.factory) : uiText('待安排工厂'));
        const versionFactoryTitle = version.stages
          ? (canReadSuppliers ? maskRoundText(devStageChainText(version.stages)) : version.stages.map(stage => `${uiText('已隐藏')}（${maskRoundText(stage.process)}）`).join(' → '))
          : (version.factory ? maskFactory(version.factory) : undefined);
        return <div key={version.id} role="listitem" className="mist-rtl-card" data-version={version.label} aria-current={current || undefined}>
          <button type="button" className="mist-rtl-open" aria-pressed={current} disabled={busy} onClick={() => onSelect(version.id)}>
            <Mono>{version.label}</Mono><span className="mist-rtl-factory" title={versionFactoryTitle}>{versionFactoryDisplay}</span>
            <span className="mist-rtl-tags"><Pill tone={status.tone}>{uiText(status.label)}</Pill>{status.flags.map(flag => <Pill key={flag.label} tone={flag.tone}>{uiText(flag.label)}</Pill>)}</span>
          </button>
          {onToggleCompare && <Checkbox checked={compareIds.includes(version.id)} disabled={busy} onChange={checked => onToggleCompare(version.id, checked)} label={<span aria-label={ui`对比 ${version.label}`}>{uiText("对比")}</span>} />}
        </div>;
      })}</div>
      {view.round && <ul className="mist-list" aria-label={ui`第 ${view.number} 轮工厂任务`} style={{ margin: '6px 0 0', padding: 0, listStyle: 'none' }}>{view.versions.filter(version => !version.minor).map(version => {
        const sync = factoryTaskSync(state, version), blocker = sync && !sync.inSync ? factoryTaskSyncBlocker(state, dev, version) : null;
        return <li key={version.id} data-task={version.label} className="mist-row" style={{ fontSize: 12.5, padding: '3px 0', flexWrap: 'wrap', gap: 6 }}>
          <Mono>{uiText(version.label)}</Mono><span className="mist-muted">{version.task ? taskSummary(version.task) : uiText('历史任务')}</span>
          {version.task?.extraRequirements && <span>{uiText("差异：")}{maskRoundText(version.task.extraRequirements)}</span>}
          {sync && !sync.inSync && <><Pill tone="warn">{uiText(blocker || !onSync ? "与共同要求不一致" : "与共同要求不一致，可同步")}</Pill>
            {onSync && <Button size="sm" icon={RefreshCw} disabled={actionLocked || !!blocker} title={uiText(blocker || undefined)} data-ai-sensitive="true" onClick={() => onSync(version)}>{uiText("同步 ")}{uiText(version.label)}</Button>}
            {blocker && <span className="mist-note">{uiText(blocker)}</span>}</>}
        </li>;
      })}</ul>}
    </div>) : <p className="mist-note" style={{ padding: '10px 22px 18px' }}>{uiText("尚未开始打样轮次。")}</p>}
    {onCompare && !!compareIds.length && <div className="mist-rtl-bar" aria-live="polite">
      <span>{uiText("已选 ")}{compareIds.length}{uiText(" 个版本：")}{compareIds.map(label).join('、')}</span><span className="mist-spacer" />
      <Button size="sm" disabled={busy || compareIds.length < 2} title={uiText(compareIds.length < 2 ? '至少选择 2 个版本' : undefined)} onClick={onCompare}>{uiText("并排对比")}</Button>
      {onClearCompare && <Button size="sm" variant="quiet" disabled={busy} onClick={onClearCompare}>{uiText("清除")}</Button>}
    </div>}
  </Card>;
}

export function NewRoundDialog({ open, state, dev, busy, writeLocked, canAddFactory = true, canReadSuppliers: canReadSuppliersProp, failure, factoryOptions, initial, addedFactory, onClose, onAddFactory, onSubmit, onUpload }: {
  open: boolean; initial?: Partial<NewRoundInput>; addedFactory?: { id: string; seq: number } | null; state: MistState; dev: MistDev; busy: boolean; writeLocked?: boolean; canAddFactory?: boolean; canReadSuppliers?: boolean; failure: string; factoryOptions: FactoryOption[];
  onClose: () => void; onAddFactory: () => void; onSubmit: (input: NewRoundInput, releaseGuard?: () => void) => void; onUpload: (files: File[]) => Promise<string[]>;
}) {
  const session = useOptionalMistSession();
  const canReadSuppliers = canReadSuppliersProp ?? (!session || session.hasPermission('suppliers:read'));
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const hiddenDialogNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskDialogText = (raw?: string | null) => (raw && hiddenDialogNames.length ? replaceHiddenCounterpartyNames(raw, hiddenDialogNames) : (raw || ''));
  const submitLocked = busy || Boolean(writeLocked);
  const versions = dev.versionIds.map(id => state.versions.find(version => version.id === id)).filter(version => !!version);
  const fabric = developmentDomain(dev.values) === 'fabric';
  const [form, setForm] = React.useState<NewRoundInput>({ factories: [], requirements: '', fileIds: [], referenceVersionIds: [], targetDate: dev.due || '' });
  const [edited, setEdited] = React.useState<Record<string, FactoryTaskInput>>({});
  const [step, setStep] = React.useState(0);
  const [initialSnapshot, setInitialSnapshot] = React.useState<string | null>(null);
  const tasks = roundTasks(dev, form, edited), input: NewRoundInput = { ...form, factoryTasks: tasks };
  const dirty = open && !writeLocked && initialSnapshot !== null && newRoundSnapshot(form, tasks) !== initialSnapshot;
  const unsaved = useUnsavedGuard({ dirty });
  const dirtyRef = React.useRef(dirty);
  const unsavedReleaseRef = React.useRef(unsaved.release);
  const unsavedRestoreRef = React.useRef(unsaved.restore);
  const mountedRef = React.useRef(true);
  const openRef = React.useRef(open);
  const uploadEpochRef = React.useRef(0);
  openRef.current = open;
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      uploadEpochRef.current += 1;
    };
  }, []);
  React.useLayoutEffect(() => {
    dirtyRef.current = dirty;
    unsavedReleaseRef.current = unsaved.release;
    unsavedRestoreRef.current = unsaved.restore;
  }, [dirty, unsaved.release, unsaved.restore]);
  React.useLayoutEffect(() => {
    uploadEpochRef.current += 1;
    if (open) {
      const nextForm: NewRoundInput = { factories: [], requirements: '', fileIds: [], referenceVersionIds: [], targetDate: dev.due || '', ...initial };
      unsavedRestoreRef.current();
      setForm(nextForm);
      setEdited({});
      setStep(initial?.resampleFromVersionId ? 2 : 0);
      setInitialSnapshot(newRoundSnapshot(nextForm, roundTasks(dev, nextForm, {})));
    } else {
      setInitialSnapshot(null);
    }
  }, [open, dev.id]);
  React.useEffect(() => {
    if (!open || !addedFactory?.id) return;
    setForm(previous => previous.stages ? previous : { ...previous, factories: [...new Set([...previous.factories, addedFactory.id])] });
  }, [open, addedFactory?.seq, addedFactory?.id]);
  const source = form.resampleFromVersionId ? state.versions.find(version => version.id === form.resampleFromVersionId) : undefined;
  const toggle = (key: 'factories' | 'referenceVersionIds', value: string, checked: boolean) => setForm(previous => ({ ...previous, [key]: checked ? [...previous[key], value] : previous[key].filter(item => item !== value) }));
  const setTask = (task: FactoryTaskInput, patch: Partial<FactoryTaskInput>) => setEdited(previous => ({ ...previous, [task.factory]: { ...task, ...patch } }));
  const blocker = developmentRoundBlocker(state, dev), preview = previewRoundLabels(state, dev, form.stages?.length ? [form.stages[form.stages.length - 1].factoryId].filter(Boolean) : form.factories);
  const displayFactoryName = (name: string) => (canReadSuppliers ? name : uiText('已隐藏'));
  const displayFactoryId = (id: string) => (canReadSuppliers ? factoryLabel(state, id) : uiText('已隐藏'));
  const unavailableSelected = (index: number) => {
    if (index < 1) return null;
    const selectedIds = [...new Set((form.stages ? form.stages.map(row => row.factoryId) : form.factories).filter(Boolean))];
    if (!selectedIds.length) return null;
    const suppliers = state.market?.suppliers || [];
    const day = supplierBusinessDay(businessNow());
    const unavailableNames: string[] = [];
    let hasArchived = false;
    let hasOther = false;
    for (const id of selectedIds) {
      const opt = factoryOptions.find(o => o.id === id);
      const sup = suppliers.find(s => s.id === id);
      if (suppliers.length > 0) {
        const isArch = Boolean(sup && supplierRelationArchivedReason(state, sup.id));
        const isOtherBlocked = !sup
          || Boolean(sup.status ? productionSupplierUnavailableReason(sup, day) : (isServiceSupplier(sup) ? '服务商不能作为生产供应商' : ''))
          || Boolean(relationHoldReason(state, { supplierId: sup.id }))
          || Boolean(opt?.unavailable);
        if (isArch || isOtherBlocked) {
          if (isArch) hasArchived = true;
          if (isOtherBlocked) hasOther = true;
          unavailableNames.push(displayFactoryName(sup?.name || opt?.name || id));
        }
      } else if (opt?.unavailable && opt.name !== '供应商档案已不存在') {
        hasOther = true;
        unavailableNames.push(displayFactoryName(opt.name));
      }
    }
    const reasonText = hasArchived && !hasOther
      ? '所选工厂已归档'
      : hasArchived && hasOther
        ? '所选工厂已暂停、停用或冻结（含已归档）'
        : '所选工厂已暂停、停用或冻结';
    return unavailableNames.length
      ? (canReadSuppliers ? `${reasonText}（${unavailableNames.join('、')}），请返回「参与工厂」更换` : `${reasonText}，请返回「参与工厂」更换`)
      : null;
  };
  const stepError = (index: number) => blocker || unavailableSelected(index) || newRoundError(input, dev, index, id => displayFactoryId(id)), error = stepError(step), last = step === NEW_ROUND_STEPS.length - 1;
  const reachable = (index: number) => index <= step || NEW_ROUND_STEPS.slice(0, index).every((_, previous) => !stepError(previous));
  const requestClose = () => { if (!busy) unsaved.guard(onClose); };
  const submit = () => {
    if (submitLocked || error) return;
    onSubmit(input, () => {
      if (dirtyRef.current) unsavedReleaseRef.current();
    });
  };
  return <><Dialog open={open} onClose={requestClose} width={760} icon={Layers} title={ui`开启第 ${nextRoundNumber(state, dev)} 轮`} preserveTitle description={uiText(form.stages ? '工序链只由末道工厂出一个版本；之前各轮记录保持不变。' : '每家参与工厂在本轮形成一个版本；之前各轮记录保持不变。')} footer={<>
    <Button variant="quiet" disabled={busy} onClick={requestClose}>{uiText("取消")}</Button>
    {step > 0 && <Button disabled={busy} onClick={() => setStep(step - 1)}>{uiText("上一步")}</Button>}
    {last ? <Button variant="primary" loading={busy} disabled={submitLocked || !!error} onClick={submit}>{uiText(error ? error : `建立 ${preview.join('、')}`)}</Button>
      : <Button variant="primary" disabled={busy || !!error} onClick={() => setStep(step + 1)}>{uiText(error ? error : `下一步：${NEW_ROUND_STEPS[step + 1]}`)}</Button>}</>}>
    <Stepper ariaLabel={uiText("开新一轮步骤")} steps={NEW_ROUND_STEPS.map((label, index) => ({ label, state: index < step ? 'done' : index === step ? 'now' : 'todo', caption: index === 1 && form.factories.length ? ui`${form.factories.length} 家` : undefined }))} onSelect={index => { if (!busy && reachable(index)) setStep(index); }} />
    {failure && <Banner tone="bad" title={uiText("本轮尚未建立")} preserveText>{uiText(failure)}</Banner>}
    {source && <Banner tone="warn" title={ui`重新打样 · 来源 ${source.label} QC 不通过`} preserveTitle>{uiText("QC 意见已带入本轮共同要求，可修改；建立后 ")}{uiText(source.label)}{uiText(" 标记为已重新打样。")}</Banner>}
    <fieldset className="mist-form-lock" disabled={submitLocked}>
    {step === 0 && <FormGrid>
      <div className="mist-field" data-full="true" role="group" aria-label={uiText("参考版本")}><span className="mist-field-label">{uiText("参考版本（可多选）")}</span>
        {versions.map(version => <Checkbox key={version!.id} disabled={submitLocked} checked={form.referenceVersionIds.includes(version!.id)} label={`${version!.label} · ${canReadSuppliers ? version!.factory : uiText('已隐藏')}`} preserveLabel onChange={checked => toggle('referenceVersionIds', version!.id, checked)} />)}
        {!versions.length && <p className="mist-note">{uiText("本案尚无可参考版本。")}</p>}</div>
    </FormGrid>}
    {step === 1 && fabric && <Field label={uiText('打样方式')} full><DevSampleModeChoice value={form.stages ? 'staged' : 'parallel'} disabled={submitLocked || !!form.resampleFromVersionId} onChange={mode => setForm(previous => { const next = { ...previous, factories: [] as string[] }; if (mode === 'staged') next.stages = previous.stages || emptyStagePlan(); else delete next.stages; return next; })} /></Field>}
    {step === 1 && form.stages && <FormGrid>
      <Field label={uiText('工序链')} full><DevStageChainEditor state={state} value={form.stages} options={canReadSuppliers ? factoryOptions : factoryOptions.map(f => ({ ...f, name: uiText('已隐藏') }))} onChange={stages => setForm(previous => ({ ...previous, stages, factories: stages.map(row => row.factoryId).filter(Boolean) }))} /></Field>
      <Field label={uiText("将建立的版本")}><p className="mist-note">{uiText(preview.length ? preview.join('、') : '选择工厂后显示')}</p></Field>
    </FormGrid>}
    {step === 1 && !form.stages && <FormGrid>
      <div className="mist-field" data-full="true" role="group" aria-label={uiText("参与工厂")}><span className="mist-field-label">{uiText("参与工厂（可留用、可新增）")}</span>
        {factoryOptions.map(factory => { const letter = caseFactoryLetters(state, dev)[factory.id]; return <Checkbox key={factory.id} checked={form.factories.includes(factory.id)} disabled={submitLocked || (factory.unavailable && !form.factories.includes(factory.id))} label={`${displayFactoryName(factory.name)}${letter ? ` · ${ui`字母 ${letter}`}` : ` · ${uiText('首次参与')}`}${factory.unavailable ? ` · ${uiText('当前不可用')}` : ''}`} preserveLabel onChange={checked => toggle('factories', factory.id, checked)} />; })}
        {!factoryOptions.length && <p className="mist-note">{uiText("尚无实际工厂，请先添加。")}</p>}{canAddFactory && <Button disabled={submitLocked} style={{ alignSelf: 'flex-start' }} onClick={onAddFactory}>{uiText("新增工厂")}</Button>}</div>
      <Field label={uiText("将建立的版本")}><p className="mist-note">{uiText(preview.length ? preview.join('、') : '选择工厂后显示')}</p></Field>
    </FormGrid>}
    {step === 2 && (() => {
      const initialReqsHasHidden = Boolean(initial?.requirements && hiddenDialogNames.length && replaceHiddenCounterpartyNames(initial.requirements, hiddenDialogNames, '__HIDDEN__') !== initial.requirements);
      return <FormGrid>
      <Field label={uiText("本轮共同要求")} required full hint={uiText("建轮时复制进各工厂任务；之后修改共同要求不会自动覆盖，需逐厂同步")}><TextArea disabled={submitLocked || initialReqsHasHidden} value={initialReqsHasHidden ? maskDialogText(form.requirements) : form.requirements} onChange={event => { if (initialReqsHasHidden) return; setForm(previous => ({ ...previous, requirements: event.target.value })); }} /></Field>
      <Field label={uiText("本轮目标日期")} required hint={uiText("各工厂要求日期默认取此日期")}><TextInput disabled={submitLocked} type="date" value={form.targetDate} onChange={event => setForm(previous => ({ ...previous, targetDate: event.target.value }))} /></Field>
      <div className="mist-field" data-full="true" role="group" aria-label={uiText("共同要求附件")}><span className="mist-field-label">{uiText("共同要求附件")}</span>
        {form.fileIds.map(id => { const rawFile = state.files.find(file => file.id === id); const maskedFiles = form.fileIds.map(x => { const f = state.files.find(file => file.id === x); return f ? { ...f, name: maskDialogText(f.name) } : undefined; }); return <div key={id} className="mist-row">{rawFile ? <FileName file={{ ...rawFile, name: maskDialogText(rawFile.name) }} files={maskedFiles} formatName={maskDialogText} /> : <span>{id}</span>}<ImageRoleTag files={state.files} ids={form.fileIds} id={id} /><span className="mist-spacer" />{imageRole(state.files, form.fileIds, id) === 'supplement' && <Button size="sm" variant="quiet" disabled={submitLocked} onClick={() => setForm(previous => ({ ...previous, fileIds: withPrimaryImage(previous.fileIds, id) }))}>{uiText("设为主图")}</Button>}<Button size="sm" variant="quiet" disabled={submitLocked} onClick={() => setForm(previous => ({ ...previous, fileIds: previous.fileIds.filter(item => item !== id) }))}>{uiText("移除")}</Button></div>; })}
        <UploadZone disabled={submitLocked} title={uiText(imageUploadTitle(state.files, form.fileIds))} hint={uiText("可附参考图、工艺单等")} onFiles={files => {
          if (submitLocked) return;
          const epoch = uploadEpochRef.current;
          void onUpload(files)
            .then(ids => {
              if (!mountedRef.current || !openRef.current || uploadEpochRef.current !== epoch || !ids.length) return;
              setForm(previous => ({ ...previous, fileIds: [...new Set([...previous.fileIds, ...ids])] }));
            })
            .catch(() => undefined);
        }} /></div>
    </FormGrid>;
    })()}
    {step === 3 && <>
      <p className="mist-note" style={{ whiteSpace: 'pre-wrap' }}>{uiText("共同要求：")}{maskDialogText(form.requirements)}</p>
      {tasks.map((task, index) => <section key={task.factory} role="group" aria-label={ui`${displayFactoryId(task.factory)} 逐厂要求`} className="mist-section" style={{ padding: '10px 0' }}>
        <div className="mist-row"><Mono preserve>{preview[index]}</Mono><b>{displayFactoryId(task.factory)}</b></div>
        <FormGrid>
          <Field label={uiText("差异要求")} full hint={uiText("只写本厂与共同要求不同的部分，可留空")}><TextArea disabled={submitLocked} value={task.extraRequirements} onChange={event => setTask(task, { extraRequirements: event.target.value })} /></Field>
          <Field label={uiText("样品形态")} required hint={uiText(fabric ? '米样按米或码；件数类单位为整数' : undefined)}><OptionInput ariaLabel="样品形态" disabled={submitLocked} options={fabric ? FABRIC_SAMPLE_FORMS : GARMENT_SAMPLE_FORMS} value={task.sampleForm} onChange={sampleForm => setTask(task, fabric ? { sampleForm, sampleUnit: sampleFormUnit(sampleForm) } : { sampleForm })} /></Field>
          <Field label={uiText("数量")} required><TextInput disabled={submitLocked} type="number" min={sampleUnitAllowsDecimal(task.sampleUnit) ? 0.0001 : 1} step={sampleUnitAllowsDecimal(task.sampleUnit) ? '0.0001' : 1} value={String(task.sampleQuantity)} onChange={event => setTask(task, { sampleQuantity: event.target.value === '' ? 0 : Number(event.target.value) })} /></Field>
          <Field label={uiText("单位")} required><OptionInput ariaLabel="单位" disabled={submitLocked} strict options={(fabric ? sampleUnitsFor('fabric', task.sampleForm) : SAMPLE_UNITS.garment.map(o => o.value)).map(u => ({ value: u, label: uiUnit(u) }))} value={task.sampleUnit} onChange={sampleUnit => setTask(task, { sampleUnit })} /></Field>
          <Field label={uiText("要求日期")} required><TextInput disabled={submitLocked} type="date" value={task.dueDate} onChange={event => setTask(task, { dueDate: event.target.value })} /></Field>
        </FormGrid>
      </section>)}
    </>}
    </fieldset>
  </Dialog>{unsaved.dialog}</>;
}

/** 修改本轮共同要求：只改轮次，不覆盖已有工厂任务；保存后各厂显示“与共同要求不一致，可同步”。 */
export function RoundRequirementsDialog({ round, state, busy, writeLocked, failure, onClose, onSubmit }: { round: MistRound | null; state?: MistState | null; busy: boolean; writeLocked?: boolean; failure: string; onClose: () => void; onSubmit: (requirements: string) => void }) {
  const session = useOptionalMistSession();
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const hiddenRoundNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const reqContainsHidden = Boolean(round?.requirements && hiddenRoundNames.length && replaceHiddenCounterpartyNames(round.requirements, hiddenRoundNames, '__HIDDEN__') !== round.requirements);
  const liveWriteRef = React.useRef({ writeLocked: Boolean(writeLocked), canWrite: !session || typeof session.hasPermission !== 'function' || session.hasPermission('products:write'), reqContainsHidden });
  liveWriteRef.current = { writeLocked: Boolean(writeLocked), canWrite: !session || typeof session.hasPermission !== 'function' || session.hasPermission('products:write'), reqContainsHidden };
  const submitLocked = busy || Boolean(writeLocked) || reqContainsHidden;
  const [value, setValue] = React.useState('');
  const [initialSnapshot, setInitialSnapshot] = React.useState<string | null>(null);
  const dirty = !!round && !writeLocked && !reqContainsHidden && initialSnapshot !== null && value !== initialSnapshot;
  const unsaved = useUnsavedGuard({ dirty });
  const unsavedRestoreRef = React.useRef(unsaved.restore);
  React.useLayoutEffect(() => {
    unsavedRestoreRef.current = unsaved.restore;
  }, [unsaved.restore]);
  React.useLayoutEffect(() => {
    if (round) {
      setValue(round.requirements);
      setInitialSnapshot(round.requirements);
      unsavedRestoreRef.current();
    } else {
      setInitialSnapshot(null);
    }
  }, [round?.id]);
  const unchanged = !!round && value.trim() === round.requirements, error = reqContainsHidden ? '当前账号无权查看本轮共同要求包含的保密信息，暂不可修改' : !value.trim() ? '请填写本轮共同要求' : unchanged ? '共同要求没有变化' : null;
  const requestClose = () => { if (!busy) unsaved.guard(onClose); };
  const handleSubmit = () => {
    const live = liveWriteRef.current;
    if (live.writeLocked || !live.canWrite || live.reqContainsHidden || error) return;
    onSubmit(value.trim());
  };
  return <><Dialog open={!!round} onClose={requestClose} icon={Pencil} title={ui`修改第 ${round?.number || ''} 轮共同要求`} preserveTitle description={uiText("不会自动覆盖已有工厂任务；保存后需在各工厂任务上逐厂同步。")} footer={<>
    <Button variant="quiet" disabled={busy} onClick={requestClose}>{uiText("取消")}</Button>
    <Button variant="primary" loading={busy} disabled={submitLocked || !!error} onClick={handleSubmit}>{uiText(error || '保存共同要求')}</Button></>}>
    {failure && <Banner tone="bad" title={uiText("尚未保存")} preserveText>{uiText(failure)}</Banner>}
    <Field label={uiText("本轮共同要求")} required full><TextArea disabled={submitLocked} value={reqContainsHidden && hiddenRoundNames.length ? replaceHiddenCounterpartyNames(value, hiddenRoundNames) : value} onChange={event => { if (reqContainsHidden) return; setValue(event.target.value); }} /></Field>
  </Dialog>{unsaved.dialog}</>;
}
