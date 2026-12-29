import { recordNumber } from '../../../../../server/src/shared/numericMap';
import React from 'react';
import { Banner, Button, Checkbox, Dialog, Field, FormGrid, Select, TextInput } from '../../../../../components/mist';
import type { FulfillmentStock } from '../../../../../server/src/shared/mistFulfillment';
import type { GarmentBreakdown } from '../../../../../server/src/shared/mistOrderBreakdown';
import type { PackingSku } from '../../../../../server/src/shared/mistPackingBreakdown';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { CARTON_DIM_PRESETS } from '../../runtime/tradeOptions';
import { FabricRollsInput } from './FabricRollsInput';
import { useUnsavedGuard } from './useUnsavedGuard';

export type PackingRow = { lineId: string; productionId?: string; carton: string; quantity: number; netWeight: number; grossWeight: number; volume: number; note: string; assortment?: PackingSku[]; fabricColor?: string };
type Source = { value: string; label: string; lineId: string; productionId?: string; plannedQuantity?: number; garmentSpec?: GarmentBreakdown; fabricColors?: string[] };
const r4 = (n: number) => Math.round(n * 10000) / 10000;
const MAX_PACKING_VALUE = 1e9;
const MAX_CARTONS = 2000;
const MAX_CARTONS_BIG = BigInt(MAX_CARTONS);
const MAX_CARTON_DIGITS = 24;

/** 外箱尺寸（长 × 宽 × 高 cm）换算为单箱体积 m³（保留 4 位小数）。 */
export function cartonVolumeFromCm(l: string, w: string, h: string): number | null {
  const nums = [Number(l), Number(w), Number(h)];
  if (!nums.every(n => Number.isFinite(n) && n > 0 && n <= MAX_PACKING_VALUE)) return null;
  const product = (nums[0] * nums[1] * nums[2]) / 1_000_000;
  if (!Number.isFinite(product) || product > MAX_PACKING_VALUE) return null;
  const rounded = r4(product);
  return Number.isFinite(rounded) && rounded >= 0 ? rounded : null;
}

/** 按起箱号 + 计划总数量 + 每箱数量推算满箱结束箱号（不超计划数）。使用 4 位定点整数 BigInt 消除 IEEE-754 除法精度漂移（如 5.7/0.3）。 */
export function computeCartonEnd(from: string, plannedQuantity: number, perCarton: number): { to: string; count: number; remainder: number } | null {
  const match = /^(.*?)(\d+)$/.exec(from.trim());
  if (!match || match[2].length > MAX_CARTON_DIGITS || !Number.isFinite(plannedQuantity) || !(plannedQuantity > 0) || plannedQuantity > MAX_PACKING_VALUE || !Number.isFinite(perCarton) || !(perCarton > 0) || perCarton > MAX_PACKING_VALUE) return null;
  const SCALE = 10_000;
  const pScaled = BigInt(Math.round(plannedQuantity * SCALE));
  const perScaled = BigInt(Math.round(perCarton * SCALE));
  if (pScaled <= 0n || perScaled <= 0n) return null;
  const countBig = pScaled / perScaled;
  if (countBig <= 0n || countBig > MAX_CARTONS_BIG) return null;
  const count = Number(countBig);
  const remScaled = pScaled % perScaled;
  const start = BigInt(match[2]), width = match[2].length;
  return {
    to: match[1] + (start + countBig - 1n).toString().padStart(width, '0'),
    count,
    remainder: Number(remScaled) / SCALE,
  };
}

/** 预览起止箱号段箱数，同时校验前缀一致与范围合法。 */
export function previewCartonRange(from: string, to: string): { count: number; error?: string } {
  const f = from.trim(), t = to.trim();
  if (!f || !t) return { count: 0 };
  const a = /^(.*?)(\d+)$/.exec(f), b = /^(.*?)(\d+)$/.exec(t);
  if (!a || !b || a[1] !== b[1]) return { count: 0, error: '起止箱号须为同一前缀的数字' };
  if (a[2].length > MAX_CARTON_DIGITS || b[2].length > MAX_CARTON_DIGITS) return { count: 0, error: '箱号数字过长（最多 24 位）' };
  const start = BigInt(a[2]), end = BigInt(b[2]);
  if (end < start) return { count: 0, error: '结束箱号不能小于开始箱号' };
  const count = end - start + 1n;
  if (count > MAX_CARTONS_BIG) return { count: 0, error: '一次最多 2000 箱' };
  return { count: Number(count) };
}

/** Carton range "1–50, 24 pcs each" for garments. Leading zeros and a prefix are kept (C001–C050). */
export function expandCartonRange(input: { from: string; to: string; quantity: number; netWeight: number; grossWeight: number; volume: number; assortment?: PackingSku[]; tailQuantity?: number }, source: Pick<Source, 'lineId' | 'productionId'>): PackingRow[] {
  const a = /^(.*?)(\d+)$/.exec(input.from.trim()), b = /^(.*?)(\d+)$/.exec(input.to.trim());
  if (!a || !b || a[1] !== b[1]) throw new Error('起止箱号须为同一前缀的数字');
  if (a[2].length > MAX_CARTON_DIGITS || b[2].length > MAX_CARTON_DIGITS) throw new Error('箱号数字过长（最多 24 位）');
  const start = BigInt(a[2]), end = BigInt(b[2]), width = a[2].length;
  if (end < start) throw new Error('结束箱号不能小于开始箱号');
  const hasTail = input.tailQuantity !== undefined && input.tailQuantity !== 0;
  if (hasTail && (!Number.isFinite(input.tailQuantity!) || !(input.tailQuantity! > 0) || input.tailQuantity! > MAX_PACKING_VALUE)) {
    throw new Error('尾箱数量须为有效正数且不超过上限');
  }
  const cartonCountBig = end - start + 1n + (hasTail ? 1n : 0n);
  if (cartonCountBig > MAX_CARTONS_BIG) throw new Error('一次最多 2000 箱');
  const fullCount = Number(end - start + 1n);
  if (!Number.isFinite(input.quantity) || !(input.quantity > 0)) throw new Error('每箱数量须大于零');
  if (input.quantity > MAX_PACKING_VALUE) throw new Error('每箱数量超出支持范围');
  if (!Number.isFinite(input.netWeight) || !(input.netWeight > 0)) throw new Error('每箱净重须大于零');
  if (input.netWeight > MAX_PACKING_VALUE) throw new Error('每箱净重超出支持范围');
  if (!Number.isFinite(input.grossWeight) || input.grossWeight < input.netWeight) throw new Error('毛重不能小于净重');
  if (input.grossWeight > MAX_PACKING_VALUE) throw new Error('每箱毛重超出支持范围');
  if (!Number.isFinite(input.volume) || input.volume < 0) throw new Error('每箱体积须为非负有效数字');
  if (input.volume > MAX_PACKING_VALUE) throw new Error('每箱体积超出支持范围');
  if (input.assortment?.length) {
    const sum = input.assortment.reduce((acc, cell) => acc + cell.quantity, 0);
    if (!Number.isFinite(sum) || sum !== input.quantity) throw new Error(`每箱分色分码合计（${sum}）须等于每箱数量（${input.quantity}）`);
  }
  const rows: PackingRow[] = Array.from({ length: fullCount }, (_, i) => ({
    ...source,
    carton: a[1] + (start + BigInt(i)).toString().padStart(width, '0'),
    quantity: input.quantity,
    netWeight: input.netWeight,
    grossWeight: input.grossWeight,
    volume: input.volume,
    note: '',
    ...(input.assortment?.length ? { assortment: input.assortment.map(cell => ({ ...cell })) } : {}),
  }));
  if (hasTail) {
    const tailQty = r4(input.tailQuantity!);
    if (!Number.isFinite(tailQty) || !(tailQty > 0)) throw new Error('尾箱数量须为有效正数且不超过上限');
    const ratio = tailQty / input.quantity;
    const tailNet = Math.max(0.01, Math.round(input.netWeight * ratio * 100) / 100);
    const tare = Math.max(0, input.grossWeight - input.netWeight);
    const tailGross = Math.max(tailNet, Math.round((tailNet + tare) * 100) / 100);
    rows.push({
      ...source,
      carton: a[1] + (end + 1n).toString().padStart(width, '0'),
      quantity: tailQty,
      netWeight: tailNet,
      grossWeight: tailGross,
      volume: input.volume,
      note: '尾箱',
    });
  }
  return rows;
}
/** Fabric packing list: one roll per line, "roll quantity netKg grossKg [m³]". */
export function parseRollPacking(raw: string, source: Pick<Source, 'lineId' | 'productionId'>, fabricColor?: string): PackingRow[] {
  const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length) throw new Error('请填写码单');
  const seen = new Set<string>();
  return lines.map((line, i) => {
    const [roll, q, net, gross, vol, ...rest] = line.split(/[\s,，\t]+/);
    const quantity = Number(q), netWeight = Number(net), grossWeight = gross === undefined ? netWeight : Number(gross), volume = vol === undefined ? 0 : Number(vol);
    if (roll && Number.isFinite(quantity) && quantity > 0 && net === undefined) throw new Error(`码单第 ${i + 1} 行缺少净重`);
    if (!roll || rest.length || !Number.isFinite(quantity) || !(quantity > 0) || quantity > MAX_PACKING_VALUE || ![netWeight, grossWeight, volume].every(n => Number.isFinite(n) && n >= 0 && n <= MAX_PACKING_VALUE)) throw new Error(`码单第 ${i + 1} 行格式无效`);
    if (!(netWeight > 0)) throw new Error(`码单第 ${i + 1} 行缺少净重`);
    if (grossWeight < netWeight) throw new Error(`码单第 ${i + 1} 行毛重小于净重`);
    if (seen.has(roll)) throw new Error(`卷号 ${roll} 重复`);
    seen.add(roll);
    return { ...source, carton: roll, quantity, netWeight, grossWeight, volume, note: '', ...(fabricColor ? { fabricColor } : {}) };
  });
}
export const rollsText = (stock: FulfillmentStock) => (stock.rolls || []).map(r => [r.roll, r.quantity, ...(r.weightKg ? [r.weightKg, r.weightKg] : [])].join(' ')).join('\n');

const packingDraftSnapshot = (state: {
  source: string;
  replace: boolean;
  range: { from: string; to: string; quantity: string; netWeight: string; grossWeight: string; volume: string };
  rolls: string;
  dims: { l: string; w: string; h: string };
  fabricColor: string;
  useAssortment: boolean;
  assortGrid: Record<string, number>;
  includeTailCarton: boolean;
}) => stableJson({
  ...state,
  assortGrid: Object.entries(state.assortGrid).filter(([, v]) => v > 0).sort(([a], [b]) => a.localeCompare(b)),
});

export function PackingRangeDialog({ fabric, sources, lots, unit, disabled = false, onClose, onApply }: { fabric: boolean; sources: Source[]; lots: Array<{ stock: FulfillmentStock; lineId: string; label: string }>; unit: (lineId: string) => string; disabled?: boolean; onClose: () => void; onApply: (rows: PackingRow[], replace: boolean) => void }) {
  useInterfaceLanguage();
  const initialSource = sources[0]?.value || '';
  const initialPicked = sources.find(s => s.value === initialSource);
  const initialFabricColor = initialPicked?.fabricColors?.length === 1 ? initialPicked.fabricColors[0] : '';
  const initialRange = { from: '1', to: '', quantity: '', netWeight: '', grossWeight: '', volume: '' };
  const initialDims = { l: '', w: '', h: '' };
  const [source, setSource] = React.useState(initialSource), [replace, setReplace] = React.useState(true), [error, setError] = React.useState('');
  const [range, setRange] = React.useState(initialRange), [rolls, setRolls] = React.useState('');
  const [dims, setDims] = React.useState(initialDims);
  const [fabricColor, setFabricColor] = React.useState(initialFabricColor);
  const [useAssortment, setUseAssortment] = React.useState(false);
  const [assortGrid, setAssortGrid] = React.useState<Record<string, number>>({});
  const [includeTailCarton, setIncludeTailCarton] = React.useState(false);
  const picked = sources.find(s => s.value === source), lotOptions = lots.filter(l => l.lineId === picked?.lineId && l.stock.rolls?.length);

  const initialSnapshotRef = React.useRef(
    packingDraftSnapshot({
      source: initialSource,
      replace: true,
      range: initialRange,
      rolls: '',
      dims: initialDims,
      fabricColor: initialFabricColor,
      useAssortment: false,
      assortGrid: {},
      includeTailCarton: false,
    }),
  );
  const currentSnapshot = React.useMemo(
    () => packingDraftSnapshot({ source, replace, range, rolls, dims, fabricColor, useAssortment, assortGrid, includeTailCarton }),
    [source, replace, range, rolls, dims, fabricColor, useAssortment, assortGrid, includeTailCarton],
  );
  const dirty = currentSnapshot !== initialSnapshotRef.current;
  const unsaved = useUnsavedGuard({ dirty });
  const requestClose = () => unsaved.guard(onClose);

  React.useEffect(() => {
    setAssortGrid({});
    setUseAssortment(false);
    setIncludeTailCarton(false);
    setError('');
    setFabricColor(picked?.fabricColors?.length === 1 ? picked.fabricColors[0] : '');
  }, [source]);

  const garmentSpec = !fabric ? picked?.garmentSpec : undefined;
  const assortmentList: PackingSku[] = garmentSpec && useAssortment
    ? garmentSpec.rows.flatMap(row => garmentSpec.sizes.map(size => ({ color: row.color, size, quantity: assortGrid[`${row.color}::${size}`] || 0 }))).filter(cell => cell.quantity > 0)
    : [];
  const assortmentSum = assortmentList.reduce((acc, cell) => acc + cell.quantity, 0);

  const updateDims = (patch: Partial<typeof dims>) => {
    const next = { ...dims, ...patch };
    setDims(next);
    const vol = cartonVolumeFromCm(next.l, next.w, next.h);
    if (vol !== null) setRange(v => ({ ...v, volume: String(vol) }));
  };

  const suggested = !fabric && picked?.plannedQuantity ? computeCartonEnd(range.from, picked.plannedQuantity, Number(range.quantity)) : null;
  const tailActive = !fabric && includeTailCarton && !!suggested && suggested.remainder > 0 && range.to.trim() === suggested.to;

  const apply = () => {
    if (disabled) return;
    try {
      if (!picked) throw new Error('请选择条目');
      const target = { lineId: picked.lineId, ...(picked.productionId ? { productionId: picked.productionId } : {}) };
      const rows = fabric
        ? parseRollPacking(rolls, target, fabricColor || undefined)
        : expandCartonRange({
          from: range.from,
          to: range.to,
          quantity: Number(range.quantity),
          netWeight: Number(range.netWeight || 0),
          grossWeight: Number(range.grossWeight || 0),
          volume: Number(range.volume || 0),
          ...(useAssortment && assortmentList.length ? { assortment: assortmentList } : {}),
          ...(tailActive && suggested ? { tailQuantity: suggested.remainder } : {}),
        }, target);
      unsaved.release();
      try {
        onApply(rows, replace);
      } catch (applyErr) {
        unsaved.restore();
        throw applyErr;
      }
    } catch (e) { setError(e instanceof Error ? e.message : '请核对录入'); }
  };
  const rangePreview = !fabric ? previewCartonRange(range.from, range.to) : { count: 0 };
  const count = rangePreview.count;
  const parsedRangeQty = Number(range.quantity);
  const previewTotal = !fabric && count > 0 && Number.isFinite(parsedRangeQty) && parsedRangeQty > 0 && parsedRangeQty <= MAX_PACKING_VALUE
    ? r4(count * parsedRangeQty + (tailActive && suggested ? suggested.remainder : 0))
    : null;
  const validPreviewTotal = previewTotal !== null && Number.isFinite(previewTotal) ? previewTotal : null;
  const previewError = rangePreview.error || (tailActive && count + 1 > MAX_CARTONS ? '一次最多 2000 箱' : undefined);
  const set = (key: keyof typeof range) => (e: React.ChangeEvent<HTMLInputElement>) => setRange(v => ({ ...v, [key]: e.target.value }));
  return <>
    <Dialog open title={uiText(fabric ? '按码单装箱' : '按箱号段装箱')} width={720} onClose={requestClose}
      footer={<>{!fabric && previewError ? <span className="mist-note mist-tone-bad">{uiText(previewError)}</span> : !fabric && validPreviewTotal !== null && <span className="mist-note">{tailActive && suggested ? ui`${count} 箱 + 1 尾箱 · 合计 ${validPreviewTotal} ${picked ? uiText(unit(picked.lineId)) : ''}` : ui`${count} 箱 · 合计 ${validPreviewTotal} ${picked ? uiText(unit(picked.lineId)) : ''}`}</span>}<span className="mist-spacer" /><Button onClick={requestClose}>{uiText('取消')}</Button><Button variant="primary" disabled={disabled} onClick={apply}>{uiText('生成装箱行')}</Button></>}>
    {error && <Banner tone="bad" title={uiText('未能生成')}>{uiText(error)}</Banner>}
    <fieldset className="mist-form-lock" disabled={disabled}>
    <FormGrid>
      <Field label={uiText('条目')} required full><Select aria-label={uiText('条目')} value={source} options={sources} onChange={e => setSource(e.target.value)} /></Field>
      {fabric ? <>
        {!!picked?.fabricColors?.length && (
          <Field label={uiText('本批统一颜色（可选）')} full>
            <Select aria-label={uiText('本批统一颜色')} value={fabricColor} options={[{ value: '', label: uiText('生成后逐件指定') }, ...picked.fabricColors.map(c => ({ value: c, label: c }))]} onChange={e => setFabricColor(e.target.value)} />
          </Field>
        )}
        {lotOptions.length > 0 && <Field label={uiText('从库存码单带入')} full><Select aria-label={uiText('从库存码单带入')} value="" options={[{ value: '', label: uiText('请选择') }, ...lotOptions.map(l => ({ value: l.stock.id, label: l.label }))]} onChange={e => { const lot = lotOptions.find(l => l.stock.id === e.target.value); if (lot) setRolls(rollsText(lot.stock)); }} /></Field>}
        <Field label={uiText('码单（逐卷明细）')} required full group><FabricRollsInput ariaLabel="码单" variant="packing" value={rolls} onChange={setRolls} /></Field>
      </> : <>
        <Field label={uiText('开始箱号')} required><TextInput aria-label={uiText('开始箱号')} value={range.from} onChange={set('from')} /></Field>
        <Field label={uiText('结束箱号')} required group>
          <span className="mist-col" style={{ gap: 6 }}>
            <TextInput aria-label={uiText('结束箱号')} value={range.to} onChange={set('to')} />
            {suggested && (
              <span className="mist-col" style={{ gap: 6 }}>
                <span className="mist-preset-bar">
                  <button type="button" className="mist-preset-chip" onClick={() => setRange(v => ({ ...v, to: suggested.to }))}>
                    {suggested.remainder > 0
                      ? ui`按计划推算至 ${suggested.to}（${suggested.count} 箱，余 ${suggested.remainder}）`
                      : ui`按计划推算至 ${suggested.to}（${suggested.count} 箱）`}
                  </button>
                </span>
                {suggested.remainder > 0 && (
                  <Checkbox
                    label={ui`同时生成尾箱（+1 箱装余数 ${suggested.remainder}）`}
                    checked={tailActive}
                    onChange={checked => {
                      setIncludeTailCarton(checked);
                      if (checked) setRange(v => ({ ...v, to: suggested.to }));
                    }}
                  />
                )}
              </span>
            )}
          </span>
        </Field>
        <Field label={picked ? ui`每箱数量（${uiText(unit(picked.lineId))}）` : uiText('每箱数量')} required><TextInput aria-label={uiText('每箱数量')} type="number" min={0} value={range.quantity} onChange={set('quantity')} /></Field>
        <Field label={uiText('每箱净重 kg')} required><TextInput aria-label={uiText('每箱净重')} type="number" min={0} step="0.01" value={range.netWeight} onChange={set('netWeight')} /></Field>
        <Field label={uiText('每箱毛重 kg')} required><TextInput aria-label={uiText('每箱毛重')} type="number" min={0} step="0.01" value={range.grossWeight} onChange={set('grossWeight')} /></Field>
        <Field label={uiText('每箱体积 m³')}><TextInput aria-label={uiText('每箱体积')} type="number" min={0} step="0.0001" suffix="m³" value={range.volume} onChange={set('volume')} /></Field>
        <Field label={uiText('外箱尺寸（长 × 宽 × 高 cm，自动算体积）')} full group>
          <div className="mist-col" style={{ gap: 6 }}>
            <div className="mist-dims-row">
              <TextInput aria-label={uiText('外箱长 cm')} type="number" min={0} step="0.1" placeholder={uiText('长')} suffix="cm" value={dims.l} onChange={e => updateDims({ l: e.target.value })} />
              <TextInput aria-label={uiText('外箱宽 cm')} type="number" min={0} step="0.1" placeholder={uiText('宽')} suffix="cm" value={dims.w} onChange={e => updateDims({ w: e.target.value })} />
              <TextInput aria-label={uiText('外箱高 cm')} type="number" min={0} step="0.1" placeholder={uiText('高')} suffix="cm" value={dims.h} onChange={e => updateDims({ h: e.target.value })} />
            </div>
            <div className="mist-preset-bar">
              {CARTON_DIM_PRESETS.map(p => (
                <button key={p.label} type="button" className="mist-preset-chip" aria-pressed={dims.l === p.l && dims.w === p.w && dims.h === p.h} onClick={() => updateDims({ l: p.l, w: p.w, h: p.h })}>
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        </Field>
        {garmentSpec && (
          <Field label={uiText('每箱统一分色分码（可选）')} full group>
            <div className="mist-col" style={{ gap: 8 }}>
              <Checkbox label={uiText('为生成的每一箱自动填入相同配比')} checked={useAssortment} onChange={setUseAssortment} />
              {useAssortment && (
                <div className="mist-composition-grid">
                  <div className="mist-breakdown-scroll" data-mist-scroll="x">
                    <table className="mist-breakdown" style={{ borderCollapse: 'separate', borderSpacing: 4, width: '100%' }}>
                      <thead>
                        <tr>
                          <th scope="col" style={{ textAlign: 'left', fontSize: 12 }}>{uiText('颜色')}</th>
                          {garmentSpec.sizes.map(size => <th key={size} scope="col" style={{ textAlign: 'right', fontSize: 12 }}>{size}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {garmentSpec.rows.map(row => (
                          <tr key={row.color}>
                            <th scope="row" style={{ textAlign: 'left', fontSize: 12, fontWeight: 500 }}>{row.color}</th>
                            {garmentSpec.sizes.map(size => {
                              const k = `${row.color}::${size}`;
                              return (
                                <td key={size}>
                                  <TextInput
                                    aria-label={ui`每箱 ${row.color} · ${size}`}
                                    type="number"
                                    min={0}
                                    step={1}
                                    placeholder="0"
                                    value={assortGrid[k] ? String(assortGrid[k]) : ''}
                                    onChange={e => {
                                      const raw = e.target.value.trim();
                                      const parsed = Number(raw);
                                      const val = raw === '' || !Number.isFinite(parsed) ? 0 : Math.min(MAX_PACKING_VALUE, Math.max(0, Math.floor(parsed)));
                                      const nextGrid = { ...assortGrid, [k]: val };
                                      setAssortGrid(nextGrid);
                                      const nextTotal = garmentSpec.rows.reduce((s, r) => s + garmentSpec.sizes.reduce((t, sz) => t + recordNumber(nextGrid, `${r.color}::${sz}`), 0), 0);
                                      setRange(v => ({ ...v, quantity: nextTotal > 0 ? String(nextTotal) : '' }));
                                    }}
                                  />
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="mist-row" style={{ gap: 8 }}>
                    <span className="mist-note">{ui`单箱配比合计 ${assortmentSum} ${picked ? uiText(unit(picked.lineId)) : ''}`}</span>
                  </div>
                </div>
              )}
            </div>
          </Field>
        )}
      </>}
    </FormGrid>
    <div style={{ marginTop: 12 }}><Checkbox label={uiText('替换当前装箱行')} disabled={disabled} checked={replace} onChange={setReplace} /></div>
    </fieldset>
  </Dialog>
  {unsaved.dialog}
  </>;
}
