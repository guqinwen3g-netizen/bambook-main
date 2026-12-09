import React from 'react';
import { Layers, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Button, Mono, TextInput } from '../../../../../components/mist';
import { uiText } from '../../../../../services/interfaceLanguage';
import { SIZE_RUN_PRESETS } from '../../runtime/tradeOptions';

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

export function SizeQuantitiesInput({ value, onChange, disabled, ariaLabel = '尺码与数量', currentQuantity, onSyncTotal }: {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  ariaLabel?: string;
  currentQuantity?: number;
  onSyncTotal?: (total: number) => void;
}) {
  const [rows, setRows] = React.useState<SizeRow[]>(() => parseSizeRows(value));
  const lastSerialized = React.useRef(value);

  React.useEffect(() => {
    if (value !== lastSerialized.current) {
      lastSerialized.current = value;
      setRows(parseSizeRows(value));
    }
  }, [value]);

  const commit = (nextRows: SizeRow[]) => {
    setRows(nextRows);
    const serialized = serializeSizeRows(nextRows);
    lastSerialized.current = serialized;
    onChange(serialized);
  };

  const addRow = () => {
    const used = new Set(rows.map(r => r.size.trim().toUpperCase()));
    const nextPreset = PRESET_SIZES.find(s => !used.has(s)) || '';
    commit([...rows, { size: nextPreset, quantity: '' }]);
  };

  const addPreset = (sizes: string[] = PRESET_SIZES) => {
    const used = new Set(rows.map(r => r.size.trim().toUpperCase()));
    const additions = sizes.filter(s => !used.has(s.toUpperCase())).map(size => ({ size, quantity: '' }));
    if (additions.length) commit([...rows, ...additions]);
  };

  const updateRow = (index: number, patch: Partial<SizeRow>) =>
    commit(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  const removeRow = (index: number) => commit(rows.filter((_, i) => i !== index));

  const totalQty = rows.reduce((sum, r) => sum + (Number.isFinite(Number(r.quantity)) ? Number(r.quantity) : 0), 0);
  const canSyncTotal = !!onSyncTotal && totalQty > 0 && (!Number.isFinite(currentQuantity) || Math.abs(totalQty - Number(currentQuantity)) > 0.0001);

  return (
    <div className="mist-col" style={{ gap: 8 }} role="group" aria-label={uiText(ariaLabel)}>
      <div className="mist-row" style={{ flexWrap: 'wrap', gap: 6 }}>
        <Button size="sm" icon={Plus} aria-label={uiText('添加尺码')} disabled={disabled} onClick={addRow}>{uiText('添加尺码')}</Button>
        <Button size="sm" icon={Layers} aria-label={uiText('常用码段 S/M/L/XL')} disabled={disabled} onClick={() => addPreset(PRESET_SIZES)}>{uiText('常用码段 S/M/L/XL')}</Button>
        {!disabled && SIZE_RUN_PRESETS.slice(1).map(preset => (
          <button key={preset.label} type="button" className="mist-preset-chip" onClick={() => addPreset(preset.sizes)}>
            {uiText(`+ ${preset.label}`)}
          </button>
        ))}
        {rows.length > 0 && <Button size="sm" variant="quiet" aria-label={uiText('清空')} disabled={disabled} onClick={() => commit([])}>{uiText('清空')}</Button>}
      </div>

      {rows.length > 0 && (
        <div className="mist-col" style={{ gap: 6, maxHeight: 240, overflowY: 'auto', paddingRight: 2 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(88px, 1fr) minmax(100px, 1fr) 32px', gap: 6, fontSize: 12, color: 'var(--mist-ink-3)' }}>
            <span>{uiText('尺码')}</span>
            <span>{uiText('数量')}</span>
            <span />
          </div>
          {rows.map((row, idx) => (
            <div key={idx} style={{ display: 'grid', gridTemplateColumns: 'minmax(88px, 1fr) minmax(100px, 1fr) 32px', gap: 6, alignItems: 'center' }}>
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
