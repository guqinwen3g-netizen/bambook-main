import React from 'react';
import { ClipboardPaste, Layers, Plus, Trash2 } from 'lucide-react';
import { Button, Mono, TextArea, TextInput } from '../../../../../components/mist';
import { uiText } from '../../../../../services/interfaceLanguage';

type RollRow = { roll: string; quantity: string; weight: string };

const cleanNumeric = (raw: string) => raw.trim().replace(/(?:kg|kgs|公斤|米|码|m|yd|yds)$/i, '').trim();

export function parseRollRows(value: string): RollRow[] {
  return value
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const [roll = '', quantity = '', weight = ''] = line.split(/[\s,，\t]+/);
      return { roll, quantity: cleanNumeric(quantity), weight: cleanNumeric(weight) };
    });
}

export function serializeRollRows(rows: RollRow[]): string {
  return rows
    .filter(r => r.roll.trim() || r.quantity.trim() || r.weight.trim())
    .map(r => [r.roll.trim(), r.quantity.trim(), r.weight.trim()].filter(Boolean).join(' '))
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

export function FabricRollsInput({ value, onChange, disabled, ariaLabel = '码单' }: {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const [rows, setRows] = React.useState<RollRow[]>(() => parseRollRows(value));
  const [mode, setMode] = React.useState<'none' | 'batch' | 'paste'>('none');
  const [prefix, setPrefix] = React.useState('R');
  const [count, setCount] = React.useState('10');
  const [qtyPerRoll, setQtyPerRoll] = React.useState('');
  const [weightPerRoll, setWeightPerRoll] = React.useState('');
  const [pasteText, setPasteText] = React.useState('');
  const lastSerialized = React.useRef(value);

  React.useEffect(() => {
    if (value !== lastSerialized.current) {
      lastSerialized.current = value;
      setRows(parseRollRows(value));
    }
  }, [value]);

  const commit = (nextRows: RollRow[]) => {
    setRows(nextRows);
    const serialized = serializeRollRows(nextRows);
    lastSerialized.current = serialized;
    onChange(serialized);
  };

  const addRow = () => commit([...rows, { roll: nextRollCode(rows), quantity: '', weight: '' }]);
  const updateRow = (index: number, patch: Partial<RollRow>) =>
    commit(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const removeRow = (index: number) => commit(rows.filter((_, i) => i !== index));

  const applyBatch = () => {
    const n = Math.min(200, Math.max(1, Math.floor(Number(count) || 0)));
    const p = prefix.trim() || 'R';
    const start = rows.length + 1;
    const width = Math.max(2, String(start + n - 1).length);
    const q = cleanNumeric(qtyPerRoll), w = cleanNumeric(weightPerRoll);
    const generated: RollRow[] = Array.from({ length: n }, (_, i) => ({
      roll: `${p}${String(start + i).padStart(width, '0')}`,
      quantity: q,
      weight: w,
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

  const totalQty = rows.reduce((sum, r) => sum + (Number.isFinite(Number(r.quantity)) ? Number(r.quantity) : 0), 0);
  const totalWeight = rows.reduce((sum, r) => sum + (Number.isFinite(Number(r.weight)) ? Number(r.weight) : 0), 0);

  return (
    <div className="mist-col" style={{ gap: 8 }} role="group" aria-label={uiText(ariaLabel)}>
      <div className="mist-row" style={{ flexWrap: 'wrap', gap: 6 }}>
        <Button size="sm" icon={Plus} disabled={disabled} onClick={addRow}>{uiText('添加一卷')}</Button>
        <Button size="sm" variant={mode === 'batch' ? 'primary' : undefined} icon={Layers} disabled={disabled} onClick={() => setMode(m => m === 'batch' ? 'none' : 'batch')}>{uiText('批量生成')}</Button>
        <Button size="sm" variant={mode === 'paste' ? 'primary' : undefined} icon={ClipboardPaste} disabled={disabled} onClick={() => setMode(m => m === 'paste' ? 'none' : 'paste')}>{uiText('从表格粘贴')}</Button>
        {rows.length > 0 && <Button size="sm" variant="quiet" disabled={disabled} onClick={() => commit([])}>{uiText('清空')}</Button>}
      </div>

      {mode === 'batch' && (
        <div className="mist-row" style={{ flexWrap: 'wrap', gap: 8, padding: 10, borderRadius: 'var(--mist-radius-sm, 8px)', background: 'var(--mist-fill)' }}>
          <TextInput aria-label={uiText('卷号前缀')} placeholder={uiText('前缀 R')} value={prefix} onChange={e => setPrefix(e.target.value)} style={{ maxWidth: 84 }} />
          <TextInput aria-label={uiText('生成卷数')} type="number" min={1} max={200} placeholder={uiText('卷数')} value={count} onChange={e => setCount(e.target.value)} style={{ maxWidth: 84 }} />
          <TextInput aria-label={uiText('每卷数量')} type="number" min={0} step="0.01" placeholder={uiText('每卷数量')} value={qtyPerRoll} onChange={e => setQtyPerRoll(e.target.value)} style={{ maxWidth: 112 }} />
          <TextInput aria-label={uiText('每卷重量')} type="number" min={0} step="0.01" placeholder={uiText('每卷 kg（选填）')} value={weightPerRoll} onChange={e => setWeightPerRoll(e.target.value)} style={{ maxWidth: 128 }} />
          <Button size="sm" variant="primary" disabled={disabled} onClick={applyBatch}>{uiText('生成')}</Button>
        </div>
      )}

      {mode === 'paste' && (
        <div className="mist-col" style={{ gap: 6, padding: 10, borderRadius: 'var(--mist-radius-sm, 8px)', background: 'var(--mist-fill)' }}>
          <TextArea rows={4} aria-label={uiText('粘贴码单文本')} placeholder={uiText('直接从 Excel 复制粘贴，每行一卷：卷号  数量  重量(选填)')} value={pasteText} onChange={e => setPasteText(e.target.value)} />
          <div className="mist-row">
            <Button size="sm" variant="primary" disabled={disabled || !pasteText.trim()} onClick={applyPaste}>{uiText('解析并导入')}</Button>
            <Button size="sm" variant="quiet" onClick={() => setMode('none')}>{uiText('取消')}</Button>
          </div>
        </div>
      )}

      {rows.length > 0 && (
        <div className="mist-col" style={{ gap: 6, maxHeight: 260, overflowY: 'auto', paddingRight: 2 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(72px, 1fr) minmax(88px, 1fr) minmax(88px, 1fr) 32px', gap: 6, fontSize: 12, color: 'var(--mist-ink-3)' }}>
            <span>{uiText('卷号')}</span>
            <span>{uiText('数量')}</span>
            <span>{uiText('重量 (kg)')}</span>
            <span />
          </div>
          {rows.map((row, idx) => (
            <div key={idx} style={{ display: 'grid', gridTemplateColumns: 'minmax(72px, 1fr) minmax(88px, 1fr) minmax(88px, 1fr) 32px', gap: 6, alignItems: 'center' }}>
              <TextInput aria-label={uiText(`第 ${idx + 1} 卷卷号`)} placeholder="R01" value={row.roll} disabled={disabled} onChange={e => updateRow(idx, { roll: e.target.value })} />
              <TextInput aria-label={uiText(`第 ${idx + 1} 卷数量`)} type="number" min={0} step="0.01" placeholder="100" value={row.quantity} disabled={disabled} onChange={e => updateRow(idx, { quantity: e.target.value })} />
              <TextInput aria-label={uiText(`第 ${idx + 1} 卷重量`)} type="number" min={0} step="0.01" placeholder={uiText('选填')} value={row.weight} disabled={disabled} onChange={e => updateRow(idx, { weight: e.target.value })} />
              <Button size="sm" variant="quiet" icon={Trash2} aria-label={uiText(`删除第 ${idx + 1} 卷`)} disabled={disabled} onClick={() => removeRow(idx)} />
            </div>
          ))}
        </div>
      )}

      {rows.length > 0 && (
        <div className="mist-note">
          {uiText('共 ')}<Mono>{rows.length}</Mono>{uiText(' 卷 · 合计数量 ')}<Mono>{Number(totalQty.toFixed(4))}</Mono>
          {totalWeight > 0 && <>{uiText(' · 总重 ')}<Mono>{Number(totalWeight.toFixed(2))}</Mono>{uiText(' kg')}</>}
        </div>
      )}
    </div>
  );
}
