import React from 'react';
import { ClipboardPaste, Layers, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Button, Mono, TextArea, TextInput } from '../../../../../components/mist';
import { uiText } from '../../../../../services/interfaceLanguage';
import { useStableKeys } from './useStableKeys';

type RollRow = { roll: string; quantity: string; weight: string; gross: string; volume: string };

const cleanNumeric = (raw: string) => raw.trim().replace(/(?:kg|kgs|公斤|米|码|m³|cbm|m3|m|yd|yds)$/i, '').trim();

export function parseRollRows(value: string): RollRow[] {
  return value
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const [roll = '', quantity = '', weight = '', gross = '', volume = ''] = line.split(/[\s,，\t]+/);
      return {
        roll,
        quantity: cleanNumeric(quantity),
        weight: cleanNumeric(weight),
        gross: cleanNumeric(gross),
        volume: cleanNumeric(volume),
      };
    });
}

export function serializeRollRows(rows: RollRow[], variant: 'stock' | 'packing' = 'stock'): string {
  return rows
    .filter(r => r.roll.trim() || r.quantity.trim() || r.weight.trim() || r.gross.trim() || r.volume.trim())
    .map(r => {
      if (variant === 'packing') {
        const net = r.weight.trim();
        const gross = r.gross.trim() || net;
        const vol = r.volume.trim();
        return [r.roll.trim(), r.quantity.trim(), net, gross, vol].filter(Boolean).join(' ');
      }
      return [r.roll.trim(), r.quantity.trim(), r.weight.trim()].filter(Boolean).join(' ');
    })
    .join('\n');
}

function nextRollCode(rows: RollRow[]): string {
  const last = [...rows].reverse().find(r => r.roll.trim())?.roll.trim();
  const match = last?.match(/^([^\d]*)(\d+)$/);
  if (match) {
    const num = String(Number(match[2]) + 1).padStart(match[2].length, '0');
    return `${match[1]}${num}`;
  }
  return `R${String(rows.length + 1).padStart(2, '0')}`;
}

export function FabricRollsInput({ value, onChange, disabled, ariaLabel = '码单', variant = 'stock', currentQuantity, onSyncTotal }: {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  ariaLabel?: string;
  variant?: 'stock' | 'packing';
  currentQuantity?: number;
  onSyncTotal?: (total: number) => void;
}) {
  const [rows, setRows] = React.useState<RollRow[]>(() => parseRollRows(value));
  const rowKeys = useStableKeys(rows.length);
  const [mode, setMode] = React.useState<'none' | 'batch' | 'paste'>('none');
  const [prefix, setPrefix] = React.useState('R');
  const [count, setCount] = React.useState('10');
  const [qtyPerRoll, setQtyPerRoll] = React.useState('');
  const [weightPerRoll, setWeightPerRoll] = React.useState('');
  const [grossPerRoll, setGrossPerRoll] = React.useState('');
  const [volPerRoll, setVolPerRoll] = React.useState('');
  const [pasteText, setPasteText] = React.useState('');
  const lastSerialized = React.useRef(value);
  const packing = variant === 'packing';

  React.useEffect(() => {
    if (value !== lastSerialized.current) {
      lastSerialized.current = value;
      const parsed = parseRollRows(value);
      rowKeys.reset(parsed.length);
      setRows(parsed);
    }
  }, [value, rowKeys.reset]);

  const commit = (nextRows: RollRow[]) => {
    setRows(nextRows);
    const serialized = serializeRollRows(nextRows, variant);
    lastSerialized.current = serialized;
    onChange(serialized);
  };

  const addRow = () => commit([...rows, { roll: nextRollCode(rows), quantity: '', weight: '', gross: '', volume: '' }]);
  const updateRow = (index: number, patch: Partial<RollRow>) =>
    commit(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const removeRow = (index: number) => {
    rowKeys.removeAt(index);
    commit(rows.filter((_, i) => i !== index));
  };

  const applyBatch = () => {
    const parsedCount = Number(count);
    const n = Math.min(200, Math.max(1, Number.isFinite(parsedCount) ? Math.floor(parsedCount) : 0));
    const p = prefix.trim() || 'R';
    const start = rows.length + 1;
    const width = Math.max(2, String(start + n - 1).length);
    const q = cleanNumeric(qtyPerRoll), w = cleanNumeric(weightPerRoll), g = cleanNumeric(grossPerRoll), v = cleanNumeric(volPerRoll);
    const generated: RollRow[] = Array.from({ length: n }, (_, i) => ({
      roll: `${p}${String(start + i).padStart(width, '0')}`,
      quantity: q,
      weight: w,
      gross: packing ? (g || w) : '',
      volume: packing ? v : '',
    }));
    commit([...rows, ...generated]);
    setMode('none');
  };

  const applyPaste = () => {
    const parsed = parseRollRows(pasteText);
    if (!parsed.length) return;
    commit([...rows, ...parsed]);
    setPasteText('');
    setMode('none');
  };

  const totalQty = Math.round(rows.reduce((sum, r) => sum + (Number.isFinite(Number(r.quantity)) ? Number(r.quantity) : 0), 0) * 10000) / 10000;
  const totalWeight = Math.round(rows.reduce((sum, r) => sum + (Number.isFinite(Number(r.weight)) ? Number(r.weight) : 0), 0) * 100) / 100;
  const totalGross = Math.round(rows.reduce((sum, r) => sum + (Number.isFinite(Number(r.gross || r.weight)) ? Number(r.gross || r.weight) : 0), 0) * 100) / 100;
  const totalVol = Math.round(rows.reduce((sum, r) => sum + (Number.isFinite(Number(r.volume)) ? Number(r.volume) : 0), 0) * 10000) / 10000;
  const canSyncTotal = !!onSyncTotal && totalQty > 0 && (!Number.isFinite(currentQuantity) || Math.abs(totalQty - Number(currentQuantity)) > 0.0001);
  const gridCols = packing
    ? 'minmax(64px, 1fr) minmax(72px, 1fr) minmax(72px, 1fr) minmax(72px, 1fr) minmax(68px, 1fr) 32px'
    : 'minmax(72px, 1fr) minmax(88px, 1fr) minmax(88px, 1fr) 32px';

  return (
    <div className="mist-col" style={{ gap: 8 }} role="group" aria-label={uiText(ariaLabel)}>
      <div className="mist-row" style={{ flexWrap: 'wrap', gap: 6 }}>
        <Button size="sm" icon={Plus} disabled={disabled} onClick={addRow}>{uiText('添加一卷')}</Button>
        <Button size="sm" variant={mode === 'batch' ? 'primary' : undefined} icon={Layers} disabled={disabled} onClick={() => setMode(m => m === 'batch' ? 'none' : 'batch')}>{uiText('批量生成')}</Button>
        <Button size="sm" variant={mode === 'paste' ? 'primary' : undefined} icon={ClipboardPaste} disabled={disabled} onClick={() => setMode(m => m === 'paste' ? 'none' : 'paste')}>{uiText('从表格粘贴')}</Button>
        {rows.length > 0 && <Button size="sm" variant="quiet" disabled={disabled} onClick={() => { rowKeys.reset(0); commit([]); }}>{uiText('清空')}</Button>}
      </div>

      {mode === 'batch' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(92px, 1fr))', gap: 8, alignItems: 'center', padding: 10, borderRadius: 'var(--mist-radius-sm, 8px)', background: 'var(--mist-fill)' }} data-rolls-batch="">
          <TextInput aria-label={uiText('卷号前缀')} placeholder={uiText('前缀 R')} value={prefix} disabled={disabled} onChange={e => setPrefix(e.target.value)} style={{ minWidth: 0 }} />
          <TextInput aria-label={uiText('生成卷数')} type="number" min={1} max={200} placeholder={uiText('卷数')} value={count} disabled={disabled} onChange={e => setCount(e.target.value)} style={{ minWidth: 0 }} />
          <TextInput aria-label={uiText('每卷数量')} type="number" min={0} step="0.01" placeholder={uiText('每卷数量')} value={qtyPerRoll} disabled={disabled} onChange={e => setQtyPerRoll(e.target.value)} style={{ minWidth: 0 }} />
          <TextInput aria-label={uiText(packing ? '每卷净重' : '每卷重量')} type="number" min={0} step="0.01" placeholder={uiText(packing ? '净重 kg' : '每卷 kg（选填）')} value={weightPerRoll} disabled={disabled} onChange={e => setWeightPerRoll(e.target.value)} style={{ minWidth: 0 }} />
          {packing && <TextInput aria-label={uiText('每卷毛重')} type="number" min={0} step="0.01" placeholder={uiText('毛重 kg')} value={grossPerRoll} disabled={disabled} onChange={e => setGrossPerRoll(e.target.value)} style={{ minWidth: 0 }} />}
          {packing && <TextInput aria-label={uiText('每卷体积')} type="number" min={0} step="0.0001" placeholder={uiText('体积 m³')} value={volPerRoll} disabled={disabled} onChange={e => setVolPerRoll(e.target.value)} style={{ minWidth: 0 }} />}
          <Button size="sm" variant="primary" disabled={disabled} onClick={applyBatch}>{uiText('生成')}</Button>
        </div>
      )}

      {mode === 'paste' && (
        <div className="mist-col" style={{ gap: 6, padding: 10, borderRadius: 'var(--mist-radius-sm, 8px)', background: 'var(--mist-fill)' }}>
          <TextArea rows={4} aria-label={uiText('粘贴码单文本')} disabled={disabled} placeholder={uiText(packing ? '直接从 Excel 复制粘贴，每行一卷：卷号  数量  净重  毛重  体积(选填)' : '直接从 Excel 复制粘贴，每行一卷：卷号  数量  重量(选填)')} value={pasteText} onChange={e => setPasteText(e.target.value)} />
          <div className="mist-row">
            <Button size="sm" variant="primary" data-ai-sensitive="false" data-ai-guide="fabric-rolls.parse-import" data-ai-guide-label={uiText('解析并导入')} disabled={disabled || !pasteText.trim()} onClick={applyPaste}>{uiText('解析并导入')}</Button>
            <Button size="sm" variant="quiet" disabled={disabled} onClick={() => setMode('none')}>{uiText('取消')}</Button>
          </div>
        </div>
      )}

      {rows.length > 0 && (
        <div style={{ maxHeight: 260, overflowX: 'auto', overflowY: 'auto', paddingRight: 2 }} data-rolls-scroll="">
          <div className="mist-col" style={{ gap: 6, minWidth: packing ? 420 : 300 }}>
            <div style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 6, fontSize: 12, color: 'var(--mist-ink-3)' }}>
              <span>{uiText('卷号')}</span>
              <span>{uiText('数量')}</span>
              <span>{uiText(packing ? '净重 (kg)' : '重量 (kg)')}</span>
              {packing && <span>{uiText('毛重 (kg)')}</span>}
              {packing && <span>{uiText('体积 (m³)')}</span>}
              <span />
            </div>
            {rows.map((row, idx) => (
              <div key={rowKeys.keys[idx]} style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 6, alignItems: 'center' }}>
                <TextInput aria-label={uiText(`第 ${idx + 1} 卷卷号`)} placeholder="R01" value={row.roll} disabled={disabled} onChange={e => updateRow(idx, { roll: e.target.value })} />
                <TextInput aria-label={uiText(`第 ${idx + 1} 卷数量`)} type="number" min={0} step="0.01" placeholder="100" value={row.quantity} disabled={disabled} onChange={e => updateRow(idx, { quantity: e.target.value })} />
                <TextInput aria-label={uiText(`第 ${idx + 1} 卷${packing ? '净重' : '重量'}`)} type="number" min={0} step="0.01" placeholder={uiText(packing ? '净重' : '选填')} value={row.weight} disabled={disabled} onChange={e => updateRow(idx, { weight: e.target.value })} />
                {packing && <TextInput aria-label={uiText(`第 ${idx + 1} 卷毛重`)} type="number" min={0} step="0.01" placeholder={uiText('毛重')} value={row.gross} disabled={disabled} onChange={e => updateRow(idx, { gross: e.target.value })} />}
                {packing && <TextInput aria-label={uiText(`第 ${idx + 1} 卷体积`)} type="number" min={0} step="0.0001" placeholder={uiText('选填')} value={row.volume} disabled={disabled} onChange={e => updateRow(idx, { volume: e.target.value })} />}
                <Button size="sm" variant="quiet" icon={Trash2} aria-label={uiText(`删除第 ${idx + 1} 卷`)} disabled={disabled} onClick={() => removeRow(idx)} />
              </div>
            ))}
          </div>
        </div>
      )}

      {rows.length > 0 && (
        <div className="mist-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <span className="mist-note">
            {uiText('共 ')}<Mono>{rows.length}</Mono>{uiText(' 卷 · 合计数量 ')}<Mono>{totalQty}</Mono>
            {packing
              ? <>{totalWeight > 0 && <>{uiText(' · 净重 ')}<Mono>{totalWeight}</Mono>{uiText(' kg')}</>}{totalGross > 0 && <>{uiText(' · 毛重 ')}<Mono>{totalGross}</Mono>{uiText(' kg')}</>}{totalVol > 0 && <>{uiText(' · 体积 ')}<Mono>{totalVol}</Mono>{uiText(' m³')}</>}</>
              : <>{totalWeight > 0 && <>{uiText(' · 总重 ')}<Mono>{totalWeight}</Mono>{uiText(' kg')}</>}</>}
          </span>
          {canSyncTotal && <Button size="sm" variant="quiet" icon={RefreshCw} disabled={disabled} onClick={() => onSyncTotal!(totalQty)}>{uiText('同步到数量')}</Button>}
        </div>
      )}
    </div>
  );
}
