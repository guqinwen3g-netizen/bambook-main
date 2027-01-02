import { uiText, ui } from '../../../../services/interfaceLanguage';
/** Fabric staged outsourcing: choose parallel comparison or a process chain, and edit the chain in order. */
import React from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2, Workflow } from 'lucide-react';
import { Button, ChoiceCards, Field, FormGrid, Pill, Select, TextArea, TextInput } from '../../../../components/mist';
import type { MistState, MistVersion } from '../../../../server/src/shared/mistWorkspace';
import { DEV_STAGE_PROCESSES, defaultStageProcess, devStageChainText, devStageHandoverBlocker, devStagePendingHandovers, devStagePlanError, type DevStagePlan } from '../../../../server/src/shared/mistDevelopmentStages';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { FailureNotice } from '../runtime/FailureNotice';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { useOptionalMistSession } from '../runtime/auth';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';

export type DevSampleMode = 'parallel' | 'staged';
type FactoryOption = { id: string; name: string; unavailable: boolean };

export function DevSampleModeChoice({ value, onChange, disabled }: { value: DevSampleMode; onChange: (value: DevSampleMode) => void; disabled?: boolean }) {
  return <ChoiceCards ariaLabel={uiText('打样方式')} cols={2} value={value} disabled={disabled} onChange={onChange} options={[
    { value: 'parallel', title: '成品比样', description: '多家工厂各出一版，比样择优' },
    { value: 'staged', title: '分段委外', description: '织厂织坯交染厂，末道出样' },
  ]} />;
}

let stageRowKeySeq = 0;
const nextStageRowKey = () => `dev-stage-row-${++stageRowKeySeq}`;

/** Ordered chain editor. The last stage returns the sample; at least two stages are needed. */
export function DevStageChainEditor({ state, value, options, onChange, disabled }: { state: MistState | null; value: DevStagePlan[]; options: FactoryOption[]; onChange: (value: DevStagePlan[]) => void; disabled?: boolean }) {
  const [rowKeys, setRowKeys] = React.useState<string[]>(() => value.map(() => nextStageRowKey()));
  React.useEffect(() => {
    setRowKeys(prev => {
      if (prev.length === value.length) return prev;
      if (prev.length > value.length) return prev.slice(0, value.length);
      return [...prev, ...Array.from({ length: value.length - prev.length }, () => nextStageRowKey())];
    });
  }, [value.length]);
  const typeOf = (id: string) => state?.market.suppliers.find(s => s.id === id)?.type;
  const update = (index: number, patch: Partial<DevStagePlan>) => onChange(value.map((row, i) => i === index ? { ...row, ...patch } : row));
  const move = (index: number, delta: number) => {
    const next = [...value], target = index + delta;
    [next[index], next[target]] = [next[target], next[index]];
    setRowKeys(prev => {
      const nextKeys = [...prev];
      while (nextKeys.length < next.length) nextKeys.push(nextStageRowKey());
      [nextKeys[index], nextKeys[target]] = [nextKeys[target], nextKeys[index]];
      return nextKeys;
    });
    onChange(next);
  };
  const remove = (index: number) => {
    setRowKeys(prev => prev.filter((_, i) => i !== index));
    onChange(value.filter((_, i) => i !== index));
  };
  const add = () => {
    setRowKeys(prev => [...prev, nextStageRowKey()]);
    onChange([...value, { factoryId: '', process: '后整理' }]);
  };
  const choices = (index: number) => options.filter(option => option.id === value[index]?.factoryId || !option.unavailable && !value.some(row => row.factoryId === option.id)).map(option => ({ value: option.id, label: option.unavailable ? ui`${option.name} · 当前不可用` : option.name, preserveLabel: true }));
  const problem = value.every(row => row.factoryId) ? devStagePlanError(value) : null;
  return <div className="mist-col" role="group" aria-label={uiText('工序链')} style={{ gap: 10 }}>
    {value.map((row, index) => <div key={rowKeys[index] ?? `dev-stage-extra-${index}`} className="mist-row" data-stage={index + 1} style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
      <Pill tone={index === value.length - 1 ? 'accent' : 'neutral'}>{uiText(index === value.length - 1 ? `第 ${index + 1} 道 · 出样` : `第 ${index + 1} 道`)}</Pill>
      <Field label={uiText('工厂')}><Select aria-label={ui`第 ${index + 1} 道工厂`} placeholder={uiText('请选择')} disabled={disabled} value={row.factoryId} options={choices(index)} onChange={event => update(index, { factoryId: event.target.value, process: defaultStageProcess(typeOf(event.target.value)) })} /></Field>
      <Field label={uiText('工序')}><Select aria-label={ui`第 ${index + 1} 道工序`} disabled={disabled} value={row.process} options={DEV_STAGE_PROCESSES.map(item => ({ value: item, label: item }))} onChange={event => update(index, { process: event.target.value as DevStagePlan['process'] })} /></Field>
      <Button size="sm" variant="quiet" icon={ArrowUp} aria-label={ui`第 ${index + 1} 道上移`} disabled={disabled || index === 0} onClick={() => move(index, -1)} />
      <Button size="sm" variant="quiet" icon={ArrowDown} aria-label={ui`第 ${index + 1} 道下移`} disabled={disabled || index === value.length - 1} onClick={() => move(index, 1)} />
      <Button size="sm" variant="quiet" icon={Trash2} aria-label={ui`删除第 ${index + 1} 道`} disabled={disabled || value.length <= 2} onClick={() => remove(index)} />
    </div>)}
    <div className="mist-row"><Button size="sm" icon={Plus} data-ai-guide="dev-stage-chain.add-stage" data-ai-guide-label={uiText('添加工序')} disabled={disabled || value.length >= 6} onClick={add}>{uiText('添加工序')}</Button></div>
    {problem && <p className="mist-field-hint" role="alert">{uiText(problem)}</p>}
  </div>;
}
export const emptyStagePlan = (): DevStagePlan[] => [{ factoryId: '', process: '织造' }, { factoryId: '', process: '染整' }];

/** Version detail: the chain, each upstream handover, and the action to record the next one. */
export function DevStageChainCard({ state, version, today, canWrite, canReadSuppliers = true, busy, onHandover, onHandoverOpen, onHandoverClose }: { state?: MistState | null; version: MistVersion; today: string; canWrite: boolean; canReadSuppliers?: boolean; busy: boolean; onHandover: (input: { stageIndex: number; quantity: number; unit: string; date: string; note: string }) => Promise<void>; onHandoverOpen?: () => void; onHandoverClose?: () => void }) {
  const session = useOptionalMistSession();
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskStageText = (raw?: string | null) => (raw && hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : raw || '');
  const stages = version.stages || [], pending = devStagePendingHandovers(version), next = pending[0];
  const [form, setForm] = React.useState<{ stageIndex: number; quantity: string; unit: string; date: string; note: string } | null>(null), [error, setError] = React.useState(''), [saving, setSaving] = React.useState(false);
  const canWriteRef = React.useRef(canWrite);
  canWriteRef.current = canWrite;
  const onCloseRef = React.useRef(onHandoverClose);
  const mountedRef = React.useRef(true);
  const busyRef = React.useRef(false);
  const epochRef = React.useRef(0);
  const activeVersionIdRef = React.useRef(version.id);
  React.useLayoutEffect(() => {
    onCloseRef.current = onHandoverClose;
  }, [onHandoverClose]);
  React.useLayoutEffect(() => {
    if (activeVersionIdRef.current !== version.id) {
      activeVersionIdRef.current = version.id;
      epochRef.current += 1;
      busyRef.current = false;
      setSaving(false);
    }
  }, [version.id]);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      epochRef.current += 1;
    };
  }, []);
  React.useEffect(() => { setForm(null); setError(''); onCloseRef.current?.(); }, [version.id]);
  const locked = busy || saving;
  const dirty = Boolean(form && next !== undefined && form.stageIndex === next && (form.quantity.trim() || form.note.trim())) && !locked;
  const unsaved = useUnsavedGuard({ dirty });
  const unsavedReleaseRef = React.useRef(unsaved.release);
  const unsavedRestoreRef = React.useRef(unsaved.restore);
  unsavedReleaseRef.current = unsaved.release;
  unsavedRestoreRef.current = unsaved.restore;
  React.useEffect(() => {
    if (form && !saving && (!canWrite || next === undefined || form.stageIndex !== next)) {
      unsavedReleaseRef.current();
      setForm(null);
      setError('');
      onCloseRef.current?.();
    }
  }, [canWrite, saving, form, next]);
  if (!stages.length) return null;
  const blocker = next === undefined ? null : devStageHandoverBlocker(version, next);
  const closeFormImmediate = () => {
    unsavedReleaseRef.current();
    onCloseRef.current?.();
    setForm(null);
    setError('');
  };
  const save = async () => {
    if (!canWrite || !canWriteRef.current || !form || next === undefined || busy || busyRef.current) return;
    const rawQty = form.quantity.trim();
    const quantity = Number(rawQty);
    const trimmedDate = form.date.trim();
    if (!/^\d+(?:\.\d{1,4})?$/.test(rawQty) || !Number.isFinite(quantity) || !(quantity > 0) || quantity > 1e9 || !form.unit.trim() || !trimmedDate || !form.note.trim()) {
      setError('请填写交接数量、单位、日期和依据');
      return;
    }
    if (!isCalendarDay(trimmedDate)) {
      setError('交接日期无效');
      return;
    }
    const capturedEpoch = epochRef.current;
    const capturedVersionId = version.id;
    const isCurrent = () => mountedRef.current && epochRef.current === capturedEpoch && activeVersionIdRef.current === capturedVersionId;
    busyRef.current = true;
    setSaving(true);
    setError('');
    unsavedReleaseRef.current();
    try {
      await onHandover({ stageIndex: next, quantity, unit: form.unit.trim(), date: trimmedDate, note: form.note.trim() });
      if (!isCurrent()) return;
      onCloseRef.current?.();
      setForm(null);
    } catch (cause) {
      if (!isCurrent()) return;
      unsavedRestoreRef.current();
      setError(cause instanceof Error ? cause.message : '交接尚未保存');
    } finally {
      if (epochRef.current === capturedEpoch) {
        busyRef.current = false;
        if (mountedRef.current) setSaving(false);
      }
    }
  };
  const maskStageFactory = (raw?: string) => (canReadSuppliers ? (raw || '') : uiText('已隐藏'));
  const chainSummaryText = canReadSuppliers
    ? devStageChainText(stages)
    : stages.map(s => `${uiText('已隐藏')}（${uiText(s.process)}）`).join(' → ');
  return <section className="mist-section" data-stage-chain style={{ padding: '10px 22px' }}>
    <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}><Workflow size={16} aria-hidden="true" /><b style={{ fontWeight: 500 }}>{uiText('工序链')}</b><span className="mist-muted" style={{ fontSize: 12.5 }}>{chainSummaryText}</span></div>
    <ol className="mist-list" style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12.5 }}>{stages.slice(0, -1).map((stage, index) => { const row = version.stageHandovers?.find(item => item.stageIndex === index); return <li key={`${stage.factoryId || stage.factory}-${stage.process}-${index}`} data-handover={index}>
      {maskStageFactory(stage.factory)} → {maskStageFactory(stages[index + 1].factory)}：{row ? <>{row.quantity} {uiText(row.unit)} · {row.date} · {maskStageText(row.note)} <span className="mist-muted">（{row.actor}）</span></> : <Pill tone="warn">{uiText('待交接')}</Pill>}
    </li>; })}</ol>
    {canWrite && next !== undefined && !form && <div className="mist-row" style={{ marginTop: 6 }}><Button size="sm" disabled={locked || !!blocker} title={uiText(blocker || undefined)} onClick={() => { onHandoverOpen?.(); setForm({ stageIndex: next, quantity: '', unit: version.task?.sampleUnit || '米', date: today, note: '' }); }}>{ui`登记 ${maskStageFactory(stages[next].factory)} 交接`}</Button></div>}
    {form && next !== undefined && form.stageIndex === next && <div className="mist-col" style={{ marginTop: 8 }}>
      {error && <FailureNotice title={'交接尚未保存'} detail={error} />}
      <FormGrid>
        <Field label={uiText('交接数量')} required><TextInput aria-label={uiText('交接数量')} disabled={locked || !canWrite} type="number" min={0} step="0.01" value={form.quantity} onChange={event => setForm({ ...form, quantity: event.target.value })} /></Field>
        <Field label={uiText('单位')} required><TextInput aria-label={uiText('交接单位')} disabled={locked || !canWrite} value={form.unit} onChange={event => setForm({ ...form, unit: event.target.value })} /></Field>
        <Field label={uiText('交接日期')} required><TextInput aria-label={uiText('交接日期')} disabled={locked || !canWrite} type="date" value={form.date} onChange={event => setForm({ ...form, date: event.target.value })} /></Field>
        <Field label={uiText('交接依据')} required full><TextArea aria-label={uiText('交接依据')} disabled={locked || !canWrite} value={form.note} onChange={event => setForm({ ...form, note: event.target.value })} /></Field>
      </FormGrid>
      <div className="mist-row"><span className="mist-spacer" /><Button variant="quiet" disabled={locked} onClick={() => unsaved.guard(closeFormImmediate)}>{uiText('取消')}</Button><Button variant="primary" loading={locked} disabled={locked || !canWrite} onClick={() => void save()}>{uiText('保存交接')}</Button></div>
    </div>}
    {unsaved.dialog}
  </section>;
}
