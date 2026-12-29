import React from 'react';
import { Layers, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Button, Mono, TextInput } from '../../../../../components/mist';
import { uiText } from '../../../../../services/interfaceLanguage';
import { SIZE_RUN_PRESETS } from '../../runtime/tradeOptions';
import { useStableKeys } from './useStableKeys';

type SizeRow = { size: string; quantity: string };

const PRESET_SIZES = ['S', 'M', 'L', 'XL'];

export function parseSizeRows(value: string): SizeRow[] {
  return value
    .split(/\r?\n|[,，;；]+/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const match = line.match(/^([^:：\s=]+)\s*[:：=\s]\s*(.*)$/);
      if (match) return { size: match[1].trim(), quantity: match[2].trim() };
      return { size: line, quantity: '' };
    });
}

export function serializeSizeRows(rows: SizeRow[]): string {
  return rows
    .filter(r => r.size.trim() || r.quantity.trim())
    .map(r => (r.quantity.trim() ? `${r.size.trim()}:${r.quantity.trim()}` : r.size.trim()))
    .join('\n');
}

export function SizeQuantitiesInput({ value, onChange, disabled, ariaLabel = '尺码与数量', currentQuantity, onSyncTotal, suggestedSizes, defaultQuantity }: {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  ariaLabel?: string;
  currentQuantity?: number;
  onSyncTotal?: (total: number) => void;
  /** 当来源生产分支 / 订单明细已有明确尺码时，优先展示分支实际尺码，避免误点无关码段。 */
  suggestedSizes?: string[];
  /** 点击快捷尺码按钮新增行（或补填数量为空的已有行）时的默认数量。 */
  defaultQuantity?: string;
}) {
  const [rows, setRows] = React.useState<SizeRow[]>(() => parseSizeRows(value));
  const rowKeys = useStableKeys(rows.length);
  const lastSerialized = React.useRef(value);
  const branchSizes = React.useMemo(() => {
    const out: string[] = [];
    for (const raw of suggestedSizes || []) {
      const s = raw.trim();
      if (s && !out.some(item => item.toLowerCase() === s.toLowerCase())) out.push(s);
    }
    return out;
  }, [suggestedSizes]);

  React.useEffect(() => {
    if (value !== lastSerialized.current) {
      lastSerialized.current = value;
      const parsed = parseSizeRows(value);
      rowKeys.reset(parsed.length);
      setRows(parsed);
    }
  }, [value, rowKeys.reset]);

  const commit = (nextRows: SizeRow[]) => {
    setRows(nextRows);
    const serialized = serializeSizeRows(nextRows);
    lastSerialized.current = serialized;
    onChange(serialized);
  };

  const addRow = () => {
    const used = new Set(rows.map(r => r.size.trim().toUpperCase()));
    const pool = branchSizes.length ? branchSizes : PRESET_SIZES;
    const nextPreset = pool.find(s => !used.has(s.toUpperCase())) || '';
    commit([...rows, { size: nextPreset, quantity: '' }]);
  };

  const addSingleSize = (size: string) => {
    const fillQty = defaultQuantity ?? '1';
    const existingIndex = rows.findIndex(r => r.size.trim().toUpperCase() === size.toUpperCase());
    if (existingIndex >= 0) {
      if (!rows[existingIndex].quantity.trim() && fillQty) {
        commit(rows.map((r, i) => (i === existingIndex ? { ...r, quantity: fillQty } : r)));
      }
      return;
    }
    commit([...rows, { size, quantity: fillQty }]);
  };

  const addPreset = (sizes: string[] = PRESET_SIZES, fillDefault?: string) => {
    const fillQty = fillDefault ?? defaultQuantity ?? '';
    let changed = false;
    const nextRows = rows.map(r => {
      if (fillQty && !r.quantity.trim() && sizes.some(s => s.toUpperCase() === r.size.trim().toUpperCase())) {
        changed = true;
        return { ...r, quantity: fillQty };
      }
      return r;
    });
    const used = new Set(nextRows.map(r => r.size.trim().toUpperCase()));
    const additions = sizes.filter(s => !used.has(s.toUpperCase())).map(size => ({ size, quantity: fillQty }));
    if (additions.length || changed) commit([...nextRows, ...additions]);
  };

  const updateRow = (index: number, patch: Partial<SizeRow>) =>
    commit(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  const removeRow = (index: number) => {
    rowKeys.removeAt(index);
    commit(rows.filter((_, i) => i !== index));
  };

  const totalQty = Math.round(rows.reduce((sum, r) => {
    const n = Number(r.quantity);
    return sum + (Number.isFinite(n) && n > 0 ? n : 0);
  }, 0) * 10000) / 10000;
  const canSyncTotal = !!onSyncTotal && totalQty > 0 && (!Number.isFinite(currentQuantity) || Math.abs(totalQty - Number(currentQuantity)) > 0.0001);

  return (
    <div className="mist-col" style={{ gap: 8 }} role="group" aria-label={uiText(ariaLabel)}>
      <div className="mist-row" style={{ flexWrap: 'wrap', gap: 6 }}>
        <Button size="sm" icon={Plus} aria-label={uiText('添加尺码')} disabled={disabled} onClick={addRow}>{uiText('添加尺码')}</Button>
        {branchSizes.length > 0 ? (
          <>
            {!disabled && branchSizes.map(size => (
              <button key={size} type="button" className="mist-preset-chip" onClick={() => addSingleSize(size)}>
                {uiText(`+ ${size}`)}
              </button>
            ))}
            {branchSizes.length > 1 && (
              <Button size="sm" icon={Layers} aria-label={uiText('本分支全部尺码')} disabled={disabled} onClick={() => addPreset(branchSizes, defaultQuantity ?? '1')}>
                {uiText('本分支全部尺码')}
              </Button>
            )}
          </>
        ) : (
          <>
            <Button size="sm" icon={Layers} aria-label={uiText('常用码段 S/M/L/XL')} disabled={disabled} onClick={() => addPreset(PRESET_SIZES)}>{uiText('常用码段 S/M/L/XL')}</Button>
            {!disabled && SIZE_RUN_PRESETS.slice(1).map(preset => (
              <button key={preset.label} type="button" className="mist-preset-chip" onClick={() => addPreset(preset.sizes)}>
                {uiText(`+ ${preset.label}`)}
              </button>
            ))}
          </>
        )}
        {rows.length > 0 && <Button size="sm" variant="quiet" aria-label={uiText('清空')} disabled={disabled} onClick={() => { rowKeys.reset(0); commit([]); }}>{uiText('清空')}</Button>}
      </div>

      {rows.length > 0 && (
        <div className="mist-col" style={{ gap: 6, maxHeight: 240, overflowY: 'auto', paddingRight: 2 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(88px, 1fr) minmax(100px, 1fr) 32px', gap: 6, fontSize: 12, color: 'var(--mist-ink-3)' }}>
            <span>{uiText('尺码')}</span>
            <span>{uiText('数量')}</span>
            <span />
          </div>
          {rows.map((row, idx) => (
            <div key={rowKeys.keys[idx]} style={{ display: 'grid', gridTemplateColumns: 'minmax(88px, 1fr) minmax(100px, 1fr) 32px', gap: 6, alignItems: 'center' }}>
              <TextInput aria-label={uiText(`第 ${idx + 1} 行尺码`)} placeholder="M" value={row.size} disabled={disabled} onChange={e => updateRow(idx, { size: e.target.value })} />
              <TextInput aria-label={uiText(`第 ${idx + 1} 行数量`)} type="number" min={0} step="1" placeholder="100" value={row.quantity} disabled={disabled} onChange={e => updateRow(idx, { quantity: e.target.value })} />
              <Button size="sm" variant="quiet" icon={Trash2} aria-label={uiText(`删除第 ${idx + 1} 行尺码`)} disabled={disabled} onClick={() => removeRow(idx)} />
            </div>
          ))}
        </div>
      )}

      {rows.length > 0 && (
        <div className="mist-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <span className="mist-note">
            {uiText('共 ')}<Mono>{rows.length}</Mono>{uiText(' 个尺码 · 合计 ')}<Mono>{totalQty}</Mono>
          </span>
          {canSyncTotal && <Button size="sm" variant="quiet" icon={RefreshCw} disabled={disabled} onClick={() => onSyncTotal!(totalQty)}>{uiText('同步到数量')}</Button>}
        </div>
      )}
    </div>
  );
}
