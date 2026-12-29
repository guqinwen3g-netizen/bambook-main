import { interfaceLocale, uiText, ui, uiUnit } from '../../../../../services/interfaceLanguage';
/** AQL sampling (garment) and four-point fabric inspection inputs for the QC report editor; the outcome is computed, not typed. */
import React from 'react';
import { Banner, Button, Card, CardBody, CardHeader, Facts, Field, FormGrid, Pill, Select, TextArea, TextInput } from '../../../../../components/mist';
import { AQL_LEVELS, aqlOutcome, fabricOutcome, type AqlInspection, type AqlLevel, type FabricInspection, type GarmentCheckStatus, type GarmentPackagingChecks } from '../../../../../server/src/shared/mistQcInspection';

export type AqlDraft = { lotSize: string; majorAql: AqlLevel; minorAql: AqlLevel; inspected: string; critical: string; major: string; minor: string; defects: string };
export const emptyAql = (lot = 0): AqlDraft => ({ lotSize: lot ? String(lot) : '', majorAql: '2.5', minorAql: '4.0', inspected: '', critical: '0', major: '0', minor: '0', defects: '' });
const safeInt = (v: string): number | null => {
  const trimmed = v.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isSafeInteger(num) && num >= 0 ? num : null;
};
export function aqlFromDraft(d: AqlDraft): AqlInspection | null {
  const lotSize = safeInt(d.lotSize);
  const inspected = safeInt(d.inspected);
  const critical = safeInt(d.critical);
  const major = safeInt(d.major);
  const minor = safeInt(d.minor);
  if (lotSize === null || lotSize < 2 || inspected === null || inspected > lotSize) return null;
  if (critical === null || major === null || minor === null) return null;
  if (!(AQL_LEVELS as readonly string[]).includes(d.majorAql) || !(AQL_LEVELS as readonly string[]).includes(d.minorAql)) return null;
  return { lotSize, majorAql: d.majorAql, minorAql: d.minorAql, inspected, critical, major, minor, defects: d.defects.trim() };
}
const outcomeOf = (value: AqlInspection | null) => { try { return value && Number.isSafeInteger(value.lotSize) && value.lotSize >= 2 ? aqlOutcome(value) : null; } catch { return null; } };
const levelOptions = AQL_LEVELS.map(level => ({ value: level, label: `AQL ${level}` }));

export function AqlCard({ value, onChange, unit = '件', disabled = false }: { value: AqlDraft; onChange: (value: AqlDraft) => void; unit?: string; disabled?: boolean }) {
  const outcome = outcomeOf(aqlFromDraft({ ...value, inspected: value.inspected.trim() || '0' }));
  const set = (patch: Partial<AqlDraft>) => onChange({ ...value, ...patch });
  const u = uiUnit(unit);
  const num = (key: keyof AqlDraft, label: string, preserveLabel = false) => <Field label={preserveLabel ? label : uiText(label)}><TextInput aria-label={preserveLabel ? label : uiText(label)} type="number" min={0} step="1" disabled={disabled} value={value[key] as string} onChange={e => set({ [key]: e.target.value } as Partial<AqlDraft>)} /></Field>;
  return <Card><CardHeader title={uiText('AQL 抽样（一般检验水平 II，正常一次抽样）')} />
    <CardBody><FormGrid>
      {num('lotSize', ui`批量（${u}）`, true)}
      <Field label={uiText('严重缺陷 AQL')}><Select aria-label={uiText('严重缺陷 AQL')} disabled={disabled} value={value.majorAql} options={levelOptions} onChange={e => set({ majorAql: e.target.value as AqlLevel })} /></Field>
      <Field label={uiText('轻微缺陷 AQL')}><Select aria-label={uiText('轻微缺陷 AQL')} disabled={disabled} value={value.minorAql} options={levelOptions} onChange={e => set({ minorAql: e.target.value as AqlLevel })} /></Field>
      {unit === '件' ? num('inspected', '实际抽检件数') : num('inspected', ui`实际抽检数量（${u}）`, true)}{num('critical', '致命缺陷')}{num('major', '严重缺陷')}{num('minor', '轻微缺陷')}
      <Field label={uiText('缺陷内容与部位')} full><TextArea aria-label={uiText('缺陷内容与部位')} disabled={disabled} value={value.defects} onChange={e => set({ defects: e.target.value })} /></Field>
    </FormGrid>
    {outcome && <Facts cols={2} items={[
      { label: '应抽样本', value: ui`${outcome.sampleSize} ${u}（字码 ${outcome.letter}）` },
      { label: '严重 Ac / Re', value: `${outcome.major.accept} / ${outcome.major.reject}` },
      { label: '轻微 Ac / Re', value: `${outcome.minor.accept} / ${outcome.minor.reject}` },
      { label: '抽样判定', value: <Pill tone={outcome.result === 'pass' ? 'ok' : 'bad'}>{uiText(outcome.result === 'pass' ? '允收' : '拒收')}</Pill> },
    ]} />}
    {outcome?.reasons.length ? <Banner tone="bad" title={uiText('抽样拒收')}>{outcome.reasons.map(r => uiText(r)).join(interfaceLocale() === 'en-US' ? '; ' : '；')}</Banner> : null}
    </CardBody></Card>;
}

export type FabricDraft = { widthInches: string; widthUnit: 'inch' | 'cm'; lengthUnit: 'yd' | 'm'; limit: string; rolls: Array<{ roll: string; dyeLot: string; yards: string; points: string }>; shade: string; shrinkageWarp: string; shrinkageWeft: string; colourfastness: string };
export const emptyFabric = (): FabricDraft => ({ widthInches: '', widthUnit: 'inch', lengthUnit: 'yd', limit: '40', rolls: [{ roll: '', dyeLot: '', yards: '', points: '' }], shade: '', shrinkageWarp: '', shrinkageWeft: '', colourfastness: '' });
const r2 = (n: number) => Math.round(n * 100) / 100;
export function fabricFromDraft(d: FabricDraft): FabricInspection | null {
  const rolls = d.rolls.filter(r => r.roll.trim() || r.dyeLot.trim() || r.yards.trim() || r.points.trim());
  const rawWidthStr = d.widthInches.trim();
  const limitStr = d.limit.trim();
  if (!rawWidthStr || !limitStr || !rolls.length) return null;
  const rawWidth = Number(rawWidthStr);
  if (!Number.isFinite(rawWidth) || rawWidth <= 0) return null;
  const widthInches = d.widthUnit === 'cm' ? r2(rawWidth / 2.54) : rawWidth;
  if (!Number.isFinite(widthInches) || widthInches <= 0) return null;
  const limit = Number(limitStr);
  if (!Number.isFinite(limit) || limit <= 0) return null;
  const parseOptFinite = (v: string): number | undefined | null => {
    const trimmed = v.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const shrinkageWarp = parseOptFinite(d.shrinkageWarp);
  const shrinkageWeft = parseOptFinite(d.shrinkageWeft);
  if (shrinkageWarp === null || shrinkageWeft === null) return null;
  const parsedRolls: FabricInspection['rolls'] = [];
  for (const r of rolls) {
    const rawPoints = r.points.trim();
    const rawLenStr = r.yards.trim();
    if (!rawPoints || !rawLenStr) return null;
    const points = Number(rawPoints);
    if (!Number.isSafeInteger(points) || points < 0) return null;
    const rawLen = Number(rawLenStr);
    if (!Number.isFinite(rawLen) || rawLen <= 0) return null;
    const yards = d.lengthUnit === 'm' ? r2(rawLen / 0.9144) : rawLen;
    if (!Number.isFinite(yards) || yards <= 0) return null;
    parsedRolls.push({ roll: r.roll.trim(), ...(r.dyeLot.trim() ? { dyeLot: r.dyeLot.trim() } : {}), yards, points });
  }
  if (!parsedRolls.every(r => Number.isFinite(r.yards) && r.yards > 0)) return null;
  return {
    widthInches,
    limit,
    rolls: parsedRolls,
    lab: {
      ...(d.shade.trim() ? { shade: d.shade.trim() } : {}),
      ...(shrinkageWarp !== undefined ? { shrinkageWarp } : {}),
      ...(shrinkageWeft !== undefined ? { shrinkageWeft } : {}),
      ...(d.colourfastness.trim() ? { colourfastness: d.colourfastness.trim() } : {}),
    },
  };
}
const fabricOutcomeOf = (value: FabricInspection | null) => {
  try {
    return value
      && Number.isFinite(value.widthInches)
      && value.widthInches > 0
      && Number.isFinite(value.limit)
      && value.limit > 0
      && value.rolls.every(r => Number.isFinite(r.yards) && r.yards > 0)
      ? fabricOutcome(value)
      : null;
  } catch {
    return null;
  }
};
export function FabricInspectionCard({ value, onChange, disabled = false }: { value: FabricDraft; onChange: (value: FabricDraft) => void; disabled?: boolean }) {
  const parsed = fabricFromDraft(value);
  const outcome = fabricOutcomeOf(parsed);
  const set = (patch: Partial<FabricDraft>) => onChange({ ...value, ...patch });
  const setRoll = (i: number, patch: Partial<FabricDraft['rolls'][number]>) => set({ rolls: value.rolls.map((r, n) => n === i ? { ...r, ...patch } : r) });
  return <Card><CardHeader title={uiText('四分制验布')} tools={<div className="mist-row mist-qc-unit-tools" style={{ gap: 8, flexWrap: 'wrap' }}>
      <Select aria-label={uiText('门幅单位')} disabled={disabled} value={value.widthUnit} options={[{ value: 'inch', label: '门幅：英寸' }, { value: 'cm', label: '门幅：cm' }]} onChange={e => { const next = e.target.value as 'inch' | 'cm'; if (next === value.widthUnit) return; const n = Number(value.widthInches); const converted = value.widthInches.trim() && Number.isFinite(n) && n > 0 ? String(next === 'cm' ? r2(n * 2.54) : r2(n / 2.54)) : value.widthInches; set({ widthUnit: next, widthInches: converted }); }} />
      <Select aria-label={uiText('长度单位')} disabled={disabled} value={value.lengthUnit} options={[{ value: 'yd', label: '长度：码' }, { value: 'm', label: '长度：米' }]} onChange={e => { const next = e.target.value as 'yd' | 'm'; if (next === value.lengthUnit) return; set({ lengthUnit: next, rolls: value.rolls.map(r => { const n = Number(r.yards); return r.yards.trim() && Number.isFinite(n) && n > 0 ? { ...r, yards: String(next === 'm' ? r2(n * 0.9144) : r2(n / 0.9144)) } : r; }) }); }} />
    </div>} />
    <CardBody><FormGrid>
      <Field label={uiText(value.widthUnit === 'cm' ? '有效门幅（cm）' : '有效门幅（英寸）')}><TextInput name="qc-effective-width" aria-label={uiText(value.widthUnit === 'cm' ? '有效门幅（cm）' : '有效门幅（英寸）')} type="number" min={0} max={value.widthUnit === 'cm' ? 508 : 200} step="0.1" disabled={disabled} value={value.widthInches} onChange={e => set({ widthInches: e.target.value })} /></Field>
      <Field label={uiText('允收分数（分/100 平方码）')}><TextInput aria-label={uiText('允收分数')} type="number" min={0} max={100} step="1" disabled={disabled} value={value.limit} onChange={e => set({ limit: e.target.value })} /></Field>
    </FormGrid>
    <div className="mist-col">{value.rolls.map((r, i) => <FormGrid key={i}>
      <Field label={uiText('卷号')}><TextInput aria-label={ui`卷号 ${i + 1}`} disabled={disabled} value={r.roll} onChange={e => setRoll(i, { roll: e.target.value })} /></Field>
      <Field label={uiText('缸号（选填）')}><TextInput aria-label={ui`缸号 ${i + 1}`} disabled={disabled} value={r.dyeLot} onChange={e => setRoll(i, { dyeLot: e.target.value })} /></Field>
      <Field label={uiText(value.lengthUnit === 'm' ? '验布米数' : '验布码数')}><TextInput name={`qc-roll-len-${i}`} aria-label={`${uiText(value.lengthUnit === 'm' ? '验布米数' : '验布码数')} ${i + 1}`} type="number" min={0} max={value.lengthUnit === 'm' ? 9144 : 10000} step="0.1" disabled={disabled} value={r.yards} onChange={e => setRoll(i, { yards: e.target.value })} /></Field>
      <Field label={uiText('扣分')} required={!!(r.roll.trim() || r.dyeLot.trim() || r.yards.trim())} error={(r.roll.trim() || r.dyeLot.trim() || r.yards.trim()) && !r.points.trim() ? uiText('请填写扣分') : undefined}><TextInput aria-label={ui`扣分 ${i + 1}`} type="number" min={0} step="1" disabled={disabled} value={r.points} onChange={e => setRoll(i, { points: e.target.value })} /></Field>
    </FormGrid>)}
      <div className="mist-row"><Button size="sm" data-ai-guide="qc-fabric.add-roll" data-ai-guide-label={uiText('添加一卷')} disabled={disabled || value.rolls.length >= 500} onClick={() => set({ rolls: [...value.rolls, { roll: '', dyeLot: '', yards: '', points: '' }] })}>{uiText('添加一卷')}</Button></div></div>
    <FormGrid>
      <Field label={uiText('色差 / 色光')}><TextInput aria-label={uiText('色差 / 色光')} disabled={disabled} value={value.shade} onChange={e => set({ shade: e.target.value })} /></Field>
      <Field label={uiText('经向缩率（%）')}><TextInput aria-label={uiText('经向缩率')} type="number" min={-30} max={30} step="0.1" disabled={disabled} value={value.shrinkageWarp} onChange={e => set({ shrinkageWarp: e.target.value })} /></Field>
      <Field label={uiText('纬向缩率（%）')}><TextInput aria-label={uiText('纬向缩率')} type="number" min={-30} max={30} step="0.1" disabled={disabled} value={value.shrinkageWeft} onChange={e => set({ shrinkageWeft: e.target.value })} /></Field>
      <Field label={uiText('色牢度')}><TextInput aria-label={uiText('色牢度')} disabled={disabled} value={value.colourfastness} onChange={e => set({ colourfastness: e.target.value })} /></Field>
    </FormGrid>
    {outcome && <Facts cols={2} items={[
      { label: '验布总码数', value: `${outcome.totalYards}` }, { label: '总扣分', value: `${outcome.totalPoints}` },
      { label: '分/100 平方码', value: `${outcome.pointsPer100}` },
      { label: '验布判定', value: <Pill tone={outcome.result === 'pass' ? 'ok' : 'bad'}>{uiText(outcome.result === 'pass' ? '允收' : '拒收')}</Pill> },
    ]} />}
    {outcome?.reasons.length ? <Banner tone="bad" title={uiText('验布拒收')}>{outcome.reasons.map(r => uiText(r)).join(interfaceLocale() === 'en-US' ? '; ' : '；')}</Banner> : null}
    </CardBody></Card>;
}
export type GarmentChecksDraft = { packaging: '' | GarmentCheckStatus; labelling: '' | GarmentCheckStatus; needleDetection: '' | GarmentCheckStatus; note: string };
export const emptyGarmentChecks = (): GarmentChecksDraft => ({ packaging: '', labelling: '', needleDetection: '', note: '' });
export function garmentChecksFromDraft(d: GarmentChecksDraft): GarmentPackagingChecks | null {
  if (!d.packaging && !d.labelling && !d.needleDetection && !d.note.trim()) return null;
  return { ...(d.packaging ? { packaging: d.packaging } : {}), ...(d.labelling ? { labelling: d.labelling } : {}), ...(d.needleDetection ? { needleDetection: d.needleDetection } : {}), ...(d.note.trim() ? { note: d.note.trim() } : {}) };
}
export const GARMENT_CHECK_LABEL: Record<GarmentCheckStatus, string> = { pass: '通过', fail: '不通过', na: '不适用' };
const CHECK_OPTIONS = [{ value: '', label: '未检' }, { value: 'pass', label: '通过' }, { value: 'fail', label: '不通过' }, { value: 'na', label: '不适用' }];
export function GarmentChecksCard({ value, onChange, disabled = false }: { value: GarmentChecksDraft; onChange: (value: GarmentChecksDraft) => void; disabled?: boolean }) {
  const set = (patch: Partial<GarmentChecksDraft>) => onChange({ ...value, ...patch });
  return <Card><CardHeader title={uiText('包装、标牌与检针核查')} />
    <CardBody><FormGrid>
      <Field label={uiText('包装与正侧唛')}><Select aria-label={uiText('包装与正侧唛')} disabled={disabled} value={value.packaging} options={CHECK_OPTIONS} onChange={e => set({ packaging: e.target.value as '' | GarmentCheckStatus })} /></Field>
      <Field label={uiText('洗水标 / 成分标 / 吊牌')}><Select aria-label={uiText('洗水标 / 成分标 / 吊牌')} disabled={disabled} value={value.labelling} options={CHECK_OPTIONS} onChange={e => set({ labelling: e.target.value as '' | GarmentCheckStatus })} /></Field>
      <Field label={uiText('检针 / 金属检测')}><Select aria-label={uiText('检针 / 金属检测')} disabled={disabled} value={value.needleDetection} options={CHECK_OPTIONS} onChange={e => set({ needleDetection: e.target.value as '' | GarmentCheckStatus })} /></Field>
      <Field label={uiText('核查备注')} full><TextInput aria-label={uiText('核查备注')} disabled={disabled} value={value.note} onChange={e => set({ note: e.target.value })} /></Field>
    </FormGrid></CardBody></Card>;
}
