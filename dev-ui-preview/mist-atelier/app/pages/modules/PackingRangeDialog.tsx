import React from 'react';
import { Banner, Button, Checkbox, Dialog, Field, FormGrid, Select, TextInput } from '../../../../../components/mist';
import type { FulfillmentStock } from '../../../../../server/src/shared/mistFulfillment';
import type { GarmentBreakdown } from '../../../../../server/src/shared/mistOrderBreakdown';
import type { PackingSku } from '../../../../../server/src/shared/mistPackingBreakdown';
import { uiText, ui } from '../../../../../services/interfaceLanguage';
import { CARTON_DIM_PRESETS } from '../../runtime/tradeOptions';
import { FabricRollsInput } from './FabricRollsInput';

export type PackingRow = { lineId: string; productionId?: string; carton: string; quantity: number; netWeight: number; grossWeight: number; volume: number; note: string; assortment?: PackingSku[]; fabricColor?: string };
type Source = { value: string; label: string; lineId: string; productionId?: string; plannedQuantity?: number; garmentSpec?: GarmentBreakdown; fabricColors?: string[] };
const r4 = (n: number) => Math.round(n * 10000) / 10000;

/** 外箱尺寸（长 × 宽 × 高 cm）换算为单箱体积 m³（保留 4 位小数）。 */
export function cartonVolumeFromCm(l: string, w: string, h: string): number | null {
  const nums = [Number(l), Number(w), Number(h)];
  return nums.every(n => Number.isFinite(n) && n > 0) ? r4((nums[0] * nums[1] * nums[2]) / 1_000_000) : null;
}

/** 按起箱号 + 计划总数量 + 每箱数量推算满箱结束箱号（不超计划数）。 */
export function computeCartonEnd(from: string, plannedQuantity: number, perCarton: number): { to: string; count: number; remainder: number } | null {
  const match = /^(.*?)(\d+)$/.exec(from.trim());
  if (!match || !(plannedQuantity > 0) || !(perCarton > 0)) return null;
  const count = Math.floor(plannedQuantity / perCarton);
  if (count <= 0 || count > 2000) return null;
  const start = Number(match[2]), width = match[2].length;
  return {
    to: match[1] + String(start + count - 1).padStart(width, '0'),
    count,
    remainder: r4(plannedQuantity - count * perCarton),
  };
}

/** Carton range "1–50, 24 pcs each" for garments. Leading zeros and a prefix are kept (C001–C050). */
export function expandCartonRange(input: { from: string; to: string; quantity: number; netWeight: number; grossWeight: number; volume: number; assortment?: PackingSku[] }, source: Pick<Source, 'lineId' | 'productionId'>): PackingRow[] {
  const a = /^(.*?)(\d+)$/.exec(input.from.trim()), b = /^(.*?)(\d+)$/.exec(input.to.trim());
  if (!a || !b || a[1] !== b[1]) throw new Error('起止箱号须为同一前缀的数字');
  const start = Number(a[2]), end = Number(b[2]), width = a[2].length;
  if (end < start) throw new Error('结束箱号不能小于开始箱号');
  if (end - start + 1 > 2000) throw new Error('一次最多 2000 箱');
  if (!(input.quantity > 0)) throw new Error('每箱数量须大于零');
  if (!(input.netWeight > 0)) throw new Error('每箱净重须大于零');
  if (input.grossWeight < input.netWeight) throw new Error('毛重不能小于净重');
  if (input.assortment?.length) {
    const sum = input.assortment.reduce((acc, cell) => acc + cell.quantity, 0);
    if (sum !== input.quantity) throw new Error(`每箱分色分码合计（${sum}）须等于每箱数量（${input.quantity}）`);
  }
  return Array.from({ length: end - start + 1 }, (_, i) => ({
    ...source,
    carton: a[1] + String(start + i).padStart(width, '0'),
    quantity: input.quantity,
    netWeight: input.netWeight,
    grossWeight: input.grossWeight,
    volume: input.volume,
    note: '',
    ...(input.assortment?.length ? { assortment: input.assortment.map(cell => ({ ...cell })) } : {}),
  }));
}
/** Fabric packing list: one roll per line, "roll quantity netKg grossKg [m³]". */
export function parseRollPacking(raw: string, source: Pick<Source, 'lineId' | 'productionId'>, fabricColor?: string): PackingRow[] {
  const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length) throw new Error('请填写码单');
  const seen = new Set<string>();
  return lines.map((line, i) => {
    const [roll, q, net, gross, vol, ...rest] = line.split(/[\s,，\t]+/);
    const quantity = Number(q), netWeight = Number(net), grossWeight = gross === undefined ? netWeight : Number(gross), volume = vol === undefined ? 0 : Number(vol);
    if (roll && quantity > 0 && net === undefined) throw new Error(`码单第 ${i + 1} 行缺少净重`);
    if (!roll || rest.length || !(quantity > 0) || ![netWeight, grossWeight, volume].every(n => Number.isFinite(n) && n >= 0)) throw new Error(`码单第 ${i + 1} 行格式无效`);
    if (!(netWeight > 0)) throw new Error(`码单第 ${i + 1} 行缺少净重`);
    if (grossWeight < netWeight) throw new Error(`码单第 ${i + 1} 行毛重小于净重`);
    if (seen.has(roll)) throw new Error(`卷号 ${roll} 重复`);
    seen.add(roll);
    return { ...source, carton: roll, quantity, netWeight, grossWeight, volume, note: '', ...(fabricColor ? { fabricColor } : {}) };
  });
}
export const rollsText = (stock: FulfillmentStock) => (stock.rolls || []).map(r => [r.roll, r.quantity, ...(r.weightKg ? [r.weightKg, r.weightKg] : [])].join(' ')).join('\n');

export function PackingRangeDialog({ fabric, sources, lots, unit, onClose, onApply }: { fabric: boolean; sources: Source[]; lots: Array<{ stock: FulfillmentStock; lineId: string; label: string }>; unit: (lineId: string) => string; onClose: () => void; onApply: (rows: PackingRow[], replace: boolean) => void }) {
  const [source, setSource] = React.useState(sources[0]?.value || ''), [replace, setReplace] = React.useState(true), [error, setError] = React.useState('');
  const [range, setRange] = React.useState({ from: '1', to: '', quantity: '', netWeight: '', grossWeight: '', volume: '' }), [rolls, setRolls] = React.useState('');
  const [dims, setDims] = React.useState({ l: '', w: '', h: '' });
  const [fabricColor, setFabricColor] = React.useState('');
  const [useAssortment, setUseAssortment] = React.useState(false);
  const [assortGrid, setAssortGrid] = React.useState<Record<string, number>>({});
  const picked = sources.find(s => s.value === source), lotOptions = lots.filter(l => l.lineId === picked?.lineId && l.stock.rolls?.length);

  React.useEffect(() => {
    setAssortGrid({});
    setUseAssortment(false);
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

  const apply = () => {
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
        }, target);
      onApply(rows, replace);
    } catch (e) { setError(e instanceof Error ? e.message : '请核对录入'); }
  };
  const count = !fabric && /\d+$/.test(range.to) && /\d+$/.test(range.from) ? Number(/\d+$/.exec(range.to)![0]) - Number(/\d+$/.exec(range.from)![0]) + 1 : 0;
  const set = (key: keyof typeof range) => (e: React.ChangeEvent<HTMLInputElement>) => setRange(v => ({ ...v, [key]: e.target.value }));
  return <Dialog open title={uiText(fabric ? '按码单装箱' : '按箱号段装箱')} width={720} onClose={onClose}
    footer={<>{!fabric && count > 0 && Number(range.quantity) > 0 && <span className="mist-note">{ui`${count} 箱 · 合计 ${r4(count * Number(range.quantity))} ${picked ? unit(picked.lineId) : ''}`}</span>}<span className="mist-spacer" /><Button onClick={onClose}>{uiText('取消')}</Button><Button variant="primary" onClick={apply}>{uiText('生成装箱行')}</Button></>}>
    {error && <Banner tone="bad" title={uiText('未能生成')}>{uiText(error)}</Banner>}
    <FormGrid>
      <Field label={uiText('条目')} required full><Select aria-label={uiText('条目')} value={source} options={sources} onChange={e => setSource(e.target.value)} /></Field>
      {fabric ? <>
        {!!picked?.fabricColors?.length && (
          <Field label={uiText('本批统一颜色（可选）')} full>
            <Select aria-label={uiText('本批统一颜色')} value={fabricColor} options={[{ value: '', label: '生成后逐件指定' }, ...picked.fabricColors.map(c => ({ value: c, label: c }))]} onChange={e => setFabricColor(e.target.value)} />
          </Field>
        )}
        {lotOptions.length > 0 && <Field label={uiText('从库存码单带入')} full><Select aria-label={uiText('从库存码单带入')} value="" options={[{ value: '', label: '请选择' }, ...lotOptions.map(l => ({ value: l.stock.id, label: l.label }))]} onChange={e => { const lot = lotOptions.find(l => l.stock.id === e.target.value); if (lot) setRolls(rollsText(lot.stock)); }} /></Field>}
        <Field label={uiText('码单（逐卷明细）')} required full><FabricRollsInput ariaLabel="码单" variant="packing" value={rolls} onChange={setRolls} /></Field>
      </> : <>
        <Field label={uiText('开始箱号')} required><TextInput aria-label={uiText('开始箱号')} value={range.from} onChange={set('from')} /></Field>
        <Field label={uiText('结束箱号')} required>
          <span className="mist-col" style={{ gap: 6 }}>
            <TextInput aria-label={uiText('结束箱号')} value={range.to} onChange={set('to')} />
            {suggested && (
              <span className="mist-preset-bar">
                <button type="button" className="mist-preset-chip" onClick={() => setRange(v => ({ ...v, to: suggested.to }))}>
                  {ui`按计划推算至 ${suggested.to}（${suggested.count} 箱${suggested.remainder > 0 ? `，余 ${suggested.remainder}` : ''}）`}
                </button>
              </span>
            )}
          </span>
        </Field>
        <Field label={uiText(`每箱数量${picked ? `（${unit(picked.lineId)}）` : ''}`)} required><TextInput aria-label={uiText('每箱数量')} type="number" min={0} value={range.quantity} onChange={set('quantity')} /></Field>
        <Field label={uiText('每箱净重 kg')}><TextInput aria-label={uiText('每箱净重')} type="number" min={0} step="0.01" value={range.netWeight} onChange={set('netWeight')} /></Field>
        <Field label={uiText('每箱毛重 kg')}><TextInput aria-label={uiText('每箱毛重')} type="number" min={0} step="0.01" value={range.grossWeight} onChange={set('grossWeight')} /></Field>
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
                                    value={assortGrid[k] ?? 0}
                                    onChange={e => {
                                      const val = Math.max(0, Math.floor(Number(e.target.value) || 0));
                                      const nextGrid = { ...assortGrid, [k]: val };
                                      setAssortGrid(nextGrid);
                                      const nextTotal = garmentSpec.rows.reduce((s, r) => s + garmentSpec.sizes.reduce((t, sz) => t + (nextGrid[`${r.color}::${sz}`] || 0), 0), 0);
                                      if (nextTotal > 0) setRange(v => ({ ...v, quantity: String(nextTotal) }));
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
                    <span className="mist-note">{ui`单箱配比合计 ${assortmentSum} ${picked ? unit(picked.lineId) : ''}`}</span>
                  </div>
                </div>
              )}
            </div>
          </Field>
        )}
      </>}
    </FormGrid>
    <div style={{ marginTop: 12 }}><Checkbox label={uiText('替换当前装箱行')} checked={replace} onChange={setReplace} /></div>
  </Dialog>;
}
