import { OrderNumberInput } from './OrderNumberInput';
import { uiText, ui } from '../../../../services/interfaceLanguage';
/** BB-ORD-3：条目规格明细编辑。成衣：颜色 × 尺码数量表；面料：颜色/色号、门幅、克重、成分 + 按颜色数量。
 * 合计仅作展示，提交后由服务端重新计算并校验。 */
import React from 'react';
import { Plus, X } from 'lucide-react';
import { Button, Field, FormGrid, IconButton, TextInput } from '../../../../components/mist';
import { breakdownTotal, type FabricBreakdown, type GarmentBreakdown, type OrderLineBreakdown } from '../../../../server/src/shared/mistOrderBreakdown';
import { formatOrderQuantity } from './orderAmounts';
import { CompositionInput } from './modules/SpecInputs';
import { useStableKeys } from './modules/useStableKeys';
import { FABRIC_WEIGHT_PRESETS, FABRIC_WIDTH_PRESETS, SIZE_RUN_PRESETS } from '../runtime/tradeOptions';

export function blankBreakdown(type: 'garment' | 'fabric'): OrderLineBreakdown {
  return type === 'garment' ? { kind: 'garment', sizes: ['S', 'M', 'L', 'XL'], rows: [{ color: '', quantities: [0, 0, 0, 0] }] } : { kind: 'fabric', composition: '', width: null, weight: null, rows: [{ color: '', quantity: 0 }] };
}
const cellStyle: React.CSSProperties = { minWidth: 64 };

type Props = { type: 'garment' | 'fabric'; value?: OrderLineBreakdown; seed?: OrderLineBreakdown; unit: string; disabled?: boolean; label?: string; lineIndex?: number; onChange: (value: OrderLineBreakdown | undefined) => void };
export function OrderBreakdownEditor({ type, value, seed, unit, disabled, label = '', lineIndex = 0, onChange }: Props) {
  const rowKeys = useStableKeys(value ? value.rows.length : 0);
  const sizeKeys = useStableKeys(value?.kind === 'garment' ? value.sizes.length : 0);
  const prefix = label ? `${label} ` : '';
  if (!value) return <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }} data-breakdown-empty>
    <span className="mist-spacer" />
    <Button size="sm" icon={Plus} disabled={disabled} data-ai-guide={`order-line-${lineIndex}.breakdown-expand`} data-ai-guide-label={uiText(type === 'garment' ? '按颜色 × 尺码填写数量' : '填写面料规格与分色数量')} onClick={() => { rowKeys.reset(0); sizeKeys.reset(0); onChange(structuredClone(seed || blankBreakdown(type))); }}>{uiText(type === 'garment' ? '按颜色 × 尺码填写数量' : '填写面料规格与分色数量')}</Button>
  </div>;
  const total = breakdownTotal(value);
  const footer = <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}><b className="mist-num" data-breakdown-total>{uiText("合计 ")}{formatOrderQuantity(total)} {uiText(unit)}</b><span className="mist-spacer" /><Button size="sm" variant="quiet" disabled={disabled} onClick={() => { rowKeys.reset(0); sizeKeys.reset(0); onChange(undefined); }}>{uiText(type === 'fabric' ? '清除面料规格' : '清除分色分码')}</Button></div>;
  if (value.kind === 'garment') {
    const set = (next: GarmentBreakdown) => onChange(next);
    const applySizeRun = (nextSizes: string[]) => {
      const indexBySize = new Map(value.sizes.map((s, idx) => [s.trim().toUpperCase(), idx]));
      sizeKeys.reset(nextSizes.length);
      set({
        kind: 'garment',
        sizes: [...nextSizes],
        rows: value.rows.map(row => ({
          ...row,
          quantities: nextSizes.map(size => {
            const oldIndex = indexBySize.get(size.trim().toUpperCase());
            return oldIndex !== undefined ? row.quantities[oldIndex] ?? 0 : 0;
          }),
        })),
      });
    };
    const sizeSig = value.sizes.map(s => s.trim().toUpperCase()).join(',');
    return <div className="mist-col" style={{ gap: 8 }} data-breakdown="garment">
      {!disabled && <div className="mist-preset-bar" role="group" aria-label={ui`${prefix}常用码段`}>
        {SIZE_RUN_PRESETS.map(preset => {
          const active = sizeSig === preset.sizes.map(s => s.toUpperCase()).join(',');
          return <button key={preset.label} type="button" className="mist-preset-chip" aria-pressed={active} onClick={() => applySizeRun(preset.sizes)}>{uiText(preset.label)}</button>;
        })}
      </div>}
      <div className="mist-breakdown-scroll" data-mist-scroll="x"><table className="mist-breakdown" aria-label={ui`${prefix}颜色 × 尺码数量`} style={{ borderCollapse: 'separate', borderSpacing: 6, tableLayout: 'fixed', width: '100%', minWidth: 280 + value.sizes.length * 120 }}>
        <colgroup><col style={{ width: 160 }} />{value.sizes.map((_, index) => <col key={sizeKeys.keys[index]} />)}<col style={{ width: 80 }} /><col style={{ width: 40 }} /></colgroup>
        <thead><tr><th scope="col">{uiText("颜色")}</th>{value.sizes.map((size, index) => <th key={sizeKeys.keys[index]} scope="col" style={cellStyle}><div className="mist-row" style={{ gap: 2 }}><TextInput name={`breakdown-${lineIndex}-size-${index}`} aria-label={ui`${prefix}尺码 ${index + 1}`} value={size} disabled={disabled} onChange={event => set({ ...value, sizes: value.sizes.map((item, i) => i === index ? event.target.value : item) })} />{value.sizes.length > 1 && <IconButton size="sm" icon={X} label={ui`${prefix}删除尺码 ${size || index + 1}`} disabled={disabled} onClick={() => { sizeKeys.removeAt(index); set({ sizes: value.sizes.filter((_, i) => i !== index), kind: 'garment', rows: value.rows.map(row => ({ ...row, quantities: row.quantities.filter((_, i) => i !== index) })) }); }} />}</div></th>)}<th scope="col">{uiText("小计")}</th><th /></tr></thead>
        <tbody>{value.rows.map((row, rowIndex) => <tr key={rowKeys.keys[rowIndex]}>
          <th scope="row"><TextInput name={`breakdown-${lineIndex}-color-${rowIndex}`} aria-label={ui`${prefix}颜色 ${rowIndex + 1}`} value={row.color} placeholder={uiText("颜色")} disabled={disabled} onChange={event => set({ ...value, rows: value.rows.map((item, i) => i === rowIndex ? { ...item, color: event.target.value } : item) })} /></th>
          {row.quantities.map((quantity, index) => <td key={sizeKeys.keys[index]} style={cellStyle}><OrderNumberInput name={`breakdown-${lineIndex}-qty-${rowIndex}-${index}`} aria-label={ui`${prefix}${row.color || ui`颜色 ${rowIndex + 1}`} · ${value.sizes[index] || ui`尺码 ${index + 1}`} 数量`} min="0" step="1" value={quantity} disabled={disabled} onValueChange={quantity => set({ ...value, rows: value.rows.map((item, i) => i === rowIndex ? { ...item, quantities: item.quantities.map((q, j) => j === index ? quantity : q) } : item) })} /></td>)}
          <td className="mist-num">{formatOrderQuantity(row.quantities.reduce((sum, q) => sum + (Number.isFinite(q) ? q : 0), 0))}</td>
          <td>{value.rows.length > 1 && <IconButton size="sm" icon={X} label={ui`${prefix}删除颜色 ${row.color || rowIndex + 1}`} disabled={disabled} onClick={() => { rowKeys.removeAt(rowIndex); set({ ...value, rows: value.rows.filter((_, i) => i !== rowIndex) }); }} />}</td>
        </tr>)}</tbody>
      </table></div>
      <div className="mist-row" style={{ gap: 8 }}><Button size="sm" icon={Plus} disabled={disabled} onClick={() => set({ ...value, rows: [...value.rows, { color: '', quantities: value.sizes.map(() => 0) }] })}>{uiText("添加颜色")}</Button><Button size="sm" icon={Plus} disabled={disabled} onClick={() => set({ ...value, sizes: [...value.sizes, ''], rows: value.rows.map(row => ({ ...row, quantities: [...row.quantities, 0] })) })}>{uiText("添加尺码")}</Button></div>
      {footer}
    </div>;
  }
  const set = (next: FabricBreakdown) => onChange(next);
  const measure = (text: string, fallback: number | null) => {
    if (text.trim() === '') return null;
    const n = Number(text);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return <div className="mist-col mist-breakdown" style={{ gap: 8 }} data-breakdown="fabric">
    <FormGrid>
      <Field label={uiText("门幅（cm）")}><span className="mist-col" style={{ gap: 6 }}><TextInput name={`breakdown-${lineIndex}-width`} aria-label={ui`${prefix}门幅（cm）`} type="number" min="0" step="any" suffix="cm" value={value.width ?? ''} disabled={disabled} onChange={event => set({ ...value, width: measure(event.target.value, value.width ?? null) })} />{!disabled && <span className="mist-preset-bar">{FABRIC_WIDTH_PRESETS.map(p => <button key={p.value} type="button" className="mist-preset-chip" aria-pressed={value.width === Number(p.value)} onClick={() => set({ ...value, width: Number(p.value) })}>{p.label}</button>)}</span>}</span></Field>
      <Field label={uiText("克重（g/m²）")}><span className="mist-col" style={{ gap: 6 }}><TextInput name={`breakdown-${lineIndex}-weight`} aria-label={ui`${prefix}克重（g/m²）`} type="number" min="0" step="any" suffix="g/m²" value={value.weight ?? ''} disabled={disabled} onChange={event => set({ ...value, weight: measure(event.target.value, value.weight ?? null) })} />{!disabled && <span className="mist-preset-bar">{FABRIC_WEIGHT_PRESETS.slice(1, 6).map(p => <button key={p.value} type="button" className="mist-preset-chip" aria-pressed={value.weight === Number(p.value)} onClick={() => set({ ...value, weight: Number(p.value) })}>{p.label}</button>)}</span>}</span></Field>
      <Field label={uiText("成分")} full><CompositionInput ariaLabel={`${prefix}成分`} guidePrefix={`order-line-${lineIndex}.composition`} value={value.composition} disabled={disabled} onChange={composition => set({ ...value, composition })} /></Field>
    </FormGrid>
    <div className="mist-col" style={{ gap: 6 }} role="group" aria-label={ui`${prefix}分色数量`}>
      {value.rows.map((row, rowIndex) => <div key={rowKeys.keys[rowIndex]} className="mist-row" style={{ gap: 6 }}>
        <TextInput name={`breakdown-${lineIndex}-color-${rowIndex}`} aria-label={ui`${prefix}颜色 / 色号 ${rowIndex + 1}`} value={row.color} placeholder={uiText("颜色 / 色号")} disabled={disabled} onChange={event => set({ ...value, rows: value.rows.map((item, i) => i === rowIndex ? { ...item, color: event.target.value } : item) })} />
        <OrderNumberInput name={`breakdown-${lineIndex}-fabric-qty-${rowIndex}`} aria-label={ui`${prefix}${row.color || ui`颜色 ${rowIndex + 1}`} 数量`} min="0" step="any" value={row.quantity} suffix={unit} disabled={disabled} onValueChange={quantity => set({ ...value, rows: value.rows.map((item, i) => i === rowIndex ? { ...item, quantity } : item) })} />
        {value.rows.length > 1 && <IconButton size="sm" icon={X} label={ui`${prefix}删除颜色 ${row.color || rowIndex + 1}`} disabled={disabled} onClick={() => { rowKeys.removeAt(rowIndex); set({ ...value, rows: value.rows.filter((_, i) => i !== rowIndex) }); }} />}
      </div>)}
    </div>
    <div className="mist-row"><Button size="sm" icon={Plus} disabled={disabled} onClick={() => set({ ...value, rows: [...value.rows, { color: '', quantity: 0 }] })}>{uiText("添加颜色")}</Button></div>
    {footer}
  </div>;
}
