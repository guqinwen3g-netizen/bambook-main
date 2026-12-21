import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { Button, Pill, TextArea, TextInput } from '../../../../../components/mist';
import { ui, uiText } from '../../../../../services/interfaceLanguage';
import { COMPOSITION_PRESETS, FIBER_TYPES, SIZE_RANGE_PRESETS, type TradeOption } from '../../runtime/tradeOptions';

export type CompositionRow = { fiber: string; percent: string };
export type CompositionFormat = 'display' | 'colon';

const PENDING_TEXT = '待工厂分析';
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * 解析常见纤维成分文本为结构化「纤维 + 比例」行。
 * 兼容「80% 羊毛 20% 羊绒」「羊毛:80\n涤纶:20」「羊毛 80% / 羊绒 20%」「待工厂分析」等写法；
 * 若遇到无法明确拆解的自由说明文本，返回 unparsed: true，保留原文本不强行覆盖。
 */
export function parseComposition(raw: string): { rows: CompositionRow[]; pending: boolean; unparsed: boolean } {
  const trimmed = (raw || '').trim();
  if (!trimmed) return { rows: [], pending: false, unparsed: false };
  if (trimmed === PENDING_TEXT) return { rows: [], pending: true, unparsed: false };

  // 1) 行或分隔符拆分（适用于 羊毛:80\n涤纶:20、80% 羊毛 / 20% 羊绒 等）
  const chunks = trimmed.split(/[\r\n、;；,，/]+/).map(s => s.trim()).filter(Boolean);
  const parseChunk = (chunk: string): CompositionRow[] | null => {
    const colon = /^([^\d:：%]+?)\s*[:：]\s*(\d+(?:\.\d+)?)\s*%?$/.exec(chunk);
    if (colon) return [{ fiber: colon[1].trim(), percent: colon[2] }];
    const pctFirstAll = [...chunk.matchAll(/(\d+(?:\.\d+)?)\s*%\s*([^\d%,，;；/\r\n]+)/g)];
    if (pctFirstAll.length > 0 && pctFirstAll.map(m => m[0]).join('').replace(/\s+/g, '') === chunk.replace(/\s+/g, '')) {
      return pctFirstAll.map(m => ({ fiber: m[2].trim(), percent: m[1] }));
    }
    const fiberFirstAll = [...chunk.matchAll(/([^\d:：%,，;；/\r\n]+?)\s*(\d+(?:\.\d+)?)\s*%/g)];
    if (fiberFirstAll.length > 0 && fiberFirstAll.map(m => m[0]).join('').replace(/\s+/g, '') === chunk.replace(/\s+/g, '')) {
      return fiberFirstAll.map(m => ({ fiber: m[1].trim(), percent: m[2] }));
    }
    return null;
  };

  const rows: CompositionRow[] = [];
  for (const chunk of chunks) {
    const parsed = parseChunk(chunk);
    if (!parsed) return { rows: [], pending: false, unparsed: true };
    rows.push(...parsed);
  }
  return rows.length ? { rows, pending: false, unparsed: false } : { rows: [], pending: false, unparsed: true };
}

export function serializeComposition(rows: CompositionRow[], format: CompositionFormat = 'display', pending = false): string {
  if (pending) return PENDING_TEXT;
  const active = rows.filter(r => r.fiber.trim() || r.percent.trim());
  if (!active.length) return '';
  if (format === 'colon') {
    return active.map(r => (r.percent.trim() ? `${r.fiber.trim()}:${r.percent.trim()}` : r.fiber.trim())).join('\n');
  }
  return active.map(r => (r.percent.trim() ? `${r.percent.trim()}% ${r.fiber.trim()}` : r.fiber.trim())).join(' ');
}

/**
 * 常用预设快捷芯片 + 自由输入：
 * - 始终保留标准 <TextInput>（支持直接手填、粘贴、键盘与现有测试 label 定位）
 * - 下方直接展示高频标准值一键点选，避免开放文本框无从下手
 */
export function PresetTextInput({
  value,
  onChange,
  presets,
  ariaLabel,
  placeholder,
  disabled,
  readOnly,
  suffix,
  icon,
  inputMode,
  maxVisiblePresets = 9,
}: {
  value: string;
  onChange: (next: string) => void;
  presets: TradeOption[];
  ariaLabel: string;
  placeholder?: string;
  disabled?: boolean;
  readOnly?: boolean;
  suffix?: React.ReactNode;
  icon?: LucideIcon;
  inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode'];
  maxVisiblePresets?: number;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const current = (value ?? '').trim();
  const shown = expanded || presets.length <= maxVisiblePresets ? presets : presets.slice(0, maxVisiblePresets);
  const locked = disabled || readOnly;

  return (
    <span className="mist-col" style={{ gap: 6 }}>
      <TextInput
        aria-label={uiText(ariaLabel)}
        value={value ?? ''}
        disabled={disabled}
        readOnly={readOnly}
        suffix={suffix}
        icon={icon}
        inputMode={inputMode}
        placeholder={placeholder ? uiText(placeholder) : undefined}
        onChange={e => onChange(e.target.value)}
      />
      {presets.length > 0 && !locked && (
        <span className="mist-preset-bar" role="group" aria-label={ui`${uiText(ariaLabel)}常用选项`}>
          {shown.map(option => {
            const active = current !== '' && current.toLowerCase() === option.value.toLowerCase();
            return (
              <button
                key={option.value}
                type="button"
                className="mist-preset-chip"
                aria-pressed={active}
                onClick={() => onChange(option.value)}
              >
                {uiText(option.label)}
              </button>
            );
          })}
          {presets.length > maxVisiblePresets && (
            <button
              type="button"
              className="mist-preset-chip"
              aria-expanded={expanded}
              onClick={() => setExpanded(v => !v)}
            >
              {expanded ? uiText('收起') : ui`更多 +${presets.length - maxVisiblePresets}`}
            </button>
          )}
        </span>
      )}
    </span>
  );
}

/** 尺码段结构化快选：一键填入国际码/欧码/裤码/均码，同时支持手填自定义码段。 */
export function SizeRangeInput({
  value,
  onChange,
  ariaLabel = '尺码段',
  placeholder = '选择下方码段，或直接输入',
  disabled,
  readOnly,
}: {
  value: string;
  onChange: (next: string) => void;
  ariaLabel?: string;
  placeholder?: string;
  disabled?: boolean;
  readOnly?: boolean;
}) {
  return (
    <PresetTextInput
      ariaLabel={ariaLabel}
      value={value}
      onChange={onChange}
      presets={SIZE_RANGE_PRESETS}
      placeholder={placeholder}
      disabled={disabled}
      readOnly={readOnly}
      maxVisiblePresets={9}
    />
  );
}

/**
 * 纤维成分结构化配比器：
 * - display 模式输出「80% 羊毛 20% 羊绒」（产品档案 / 报价单 / 面料订单规格）
 * - colon 模式输出「羊毛:80\n涤纶:20」或「待工厂分析」（面料开发目标成分，直连服务端 100% 校验）
 * - 支持一键常用配方、逐行纤维 + 比例 %、实时合计 100% 校验、一键补齐余下比例
 */
export function CompositionInput({
  value,
  onChange,
  ariaLabel = '成分',
  format = 'display',
  allowPending = false,
  defaultExpanded = false,
  guidePrefix = 'composition',
  disabled,
  readOnly,
}: {
  value: string;
  onChange: (next: string) => void;
  ariaLabel?: string;
  format?: CompositionFormat;
  allowPending?: boolean;
  defaultExpanded?: boolean;
  guidePrefix?: string;
  disabled?: boolean;
  readOnly?: boolean;
}) {
  const safeValue = value ?? '';
  const parsed = React.useMemo(() => parseComposition(safeValue), [safeValue]);
  const nextRowId = React.useRef(0);
  const tagRows = React.useCallback((list: CompositionRow[]) => list.map(r => ({ ...r, id: `cr-${++nextRowId.current}` })), []);
  const [rows, setRows] = React.useState<Array<CompositionRow & { id: string }>>(() => tagRows(parsed.rows));
  const [builderOpen, setBuilderOpen] = React.useState(defaultExpanded || (parsed.rows.length > 0 && format === 'colon'));
  const lastSerialized = React.useRef(safeValue);
  const fiberListId = React.useId();
  const locked = disabled || readOnly;

  React.useEffect(() => {
    if (safeValue !== lastSerialized.current) {
      lastSerialized.current = safeValue;
      const next = parseComposition(safeValue);
      setRows(tagRows(next.rows));
    }
  }, [safeValue, tagRows]);

  const commitRows = (nextRows: Array<CompositionRow & { id: string }>, pending = false) => {
    setRows(nextRows);
    const serialized = serializeComposition(nextRows, format, pending);
    lastSerialized.current = serialized;
    onChange(serialized);
  };

  const applyRaw = (next: string) => {
    const clean = next ?? '';
    lastSerialized.current = clean;
    const parsedNext = parseComposition(clean);
    setRows(tagRows(parsedNext.rows));
    onChange(clean);
  };

  const sum = round2(rows.reduce((acc, r) => acc + (Number.isFinite(Number(r.percent)) ? Number(r.percent) : 0), 0));
  const remaining = round2(100 - sum);
  const hasNumericRows = rows.some(r => r.percent.trim() !== '');
  const exact100 = hasNumericRows && Math.abs(sum - 100) < 1e-6;

  const updateRow = (id: string, patch: Partial<CompositionRow>) => {
    if (patch.percent !== undefined) {
      const rawPct = patch.percent;
      if (rawPct.includes('-') || (rawPct.trim() !== '' && Number(rawPct) < 0)) return;
    }
    commitRows(rows.map(r => (r.id === id ? { ...r, ...patch } : r)));
  };

  const addFiberRow = () => {
    setBuilderOpen(true);
    const used = new Set(rows.map(r => r.fiber.trim()));
    const nextFiber = FIBER_TYPES.find(f => !used.has(f.value))?.value || '';
    const autoPct = remaining > 0 && remaining <= 100 ? String(remaining) : '';
    commitRows([...rows, { id: `cr-${++nextRowId.current}`, fiber: nextFiber, percent: autoPct }]);
  };

  const removeRow = (id: string) => {
    commitRows(rows.filter(r => r.id !== id));
  };

  const fillRemaining = () => {
    if (!(remaining > 0)) return;
    const emptyRow = rows.find(r => !r.percent.trim());
    if (emptyRow) {
      updateRow(emptyRow.id, { percent: String(remaining) });
      return;
    }
    const used = new Set(rows.map(r => r.fiber.trim()));
    const nextFiber = FIBER_TYPES.find(f => !used.has(f.value))?.value || '';
    commitRows([...rows, { id: `cr-${++nextRowId.current}`, fiber: nextFiber, percent: String(remaining) }]);
  };

  return (
    <span className="mist-composition-box">
      {format === 'colon' ? (
        <TextArea
          rows={Math.max(2, Math.min(6, Math.max(rows.length, safeValue.split(/\r?\n/).length)))}
          aria-label={uiText(ariaLabel)}
          value={safeValue}
          disabled={disabled}
          readOnly={readOnly}
          placeholder={uiText('如 羊毛:80 / 涤纶:20')}
          onChange={e => applyRaw(e.target.value)}
        />
      ) : (
        <TextInput
          aria-label={uiText(ariaLabel)}
          value={safeValue}
          disabled={disabled}
          readOnly={readOnly}
          placeholder={uiText('如 80% 羊毛 20% 羊绒')}
          onChange={e => applyRaw(e.target.value)}
        />
      )}

      {!locked && (
        <span className="mist-preset-bar" role="group" aria-label={ui`${uiText(ariaLabel)}常用配比`}>
          {allowPending && (
            <button
              type="button"
              className="mist-preset-chip"
              aria-pressed={parsed.pending}
              onClick={() => commitRows([], true)}
            >
              {uiText(PENDING_TEXT)}
            </button>
          )}
          {COMPOSITION_PRESETS.slice(0, 6).map(preset => {
            const targetValue = serializeComposition(preset.rows, format);
            const active = safeValue.trim() === targetValue;
            return (
              <button
                key={preset.label}
                type="button"
                className="mist-preset-chip"
                aria-pressed={active}
                onClick={() => commitRows(tagRows(preset.rows.map(r => ({ ...r }))))}
              >
                {uiText(preset.label)}
              </button>
            );
          })}
          <button
            type="button"
            className="mist-preset-chip"
            aria-pressed={builderOpen}
            data-ai-guide={`${guidePrefix}.toggle-builder`}
            data-ai-guide-label={uiText(builderOpen ? '收起配比器' : '逐项配比')}
            onClick={() => {
              const nextOpen = !builderOpen;
              setBuilderOpen(nextOpen);
              if (nextOpen && rows.length === 0 && !parsed.unparsed) {
                setRows([{ id: `cr-${++nextRowId.current}`, fiber: '', percent: '' }]);
              }
            }}
          >
            <SlidersHorizontal size={12} aria-hidden="true" />
            {uiText(builderOpen ? '收起配比器' : '逐项配比')}
          </button>
          {hasNumericRows && (
            <Pill plain tone={exact100 ? 'ok' : 'warn'}>
              {exact100
                ? uiText('合计 100%')
                : remaining > 0
                  ? ui`合计 ${sum}% · 差 ${remaining}%`
                  : ui`合计 ${sum}% · 超 ${round2(-remaining)}%`}
            </Pill>
          )}
        </span>
      )}

      {!locked && builderOpen && (
        <span className="mist-composition-grid" role="group" aria-label={ui`${uiText(ariaLabel)}配比明细`}>
          <datalist id={fiberListId}>
            {FIBER_TYPES.map(f => <option key={f.value} value={f.value} />)}
          </datalist>
          {parsed.unparsed && (
            <span className="mist-note" role="status">{uiText('原文本无法按比例拆解，添加纤维将替换原内容')}</span>
          )}
          {rows.map((row, idx) => (
            <span key={row.id} className="mist-composition-row">
              <TextInput
                aria-label={ui`${uiText(ariaLabel)}第 ${idx + 1} 种纤维`}
                list={fiberListId}
                placeholder={uiText('纤维（如 羊毛）')}
                value={row.fiber}
                onChange={e => updateRow(row.id, { fiber: e.target.value })}
              />
              <TextInput
                aria-label={ui`${uiText(ariaLabel)}第 ${idx + 1} 种比例`}
                type="number"
                min={0}
                max={100}
                step="0.1"
                suffix="%"
                placeholder="0"
                value={row.percent}
                onKeyDown={e => { if (['-', 'e', 'E', '+'].includes(e.key)) e.preventDefault(); }}
                onChange={e => updateRow(row.id, { percent: e.target.value })}
              />
              <Button
                size="sm"
                variant="quiet"
                icon={Trash2}
                aria-label={ui`删除第 ${idx + 1} 种纤维`}
                onClick={() => removeRow(row.id)}
              />
            </span>
          ))}
          <span className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <Button size="sm" icon={Plus} data-ai-guide={`${guidePrefix}.add-fiber`} data-ai-guide-label={uiText('添加纤维')} onClick={addFiberRow}>{uiText('添加纤维')}</Button>
            {remaining > 0 && remaining < 100 && (
              <Button size="sm" variant="quiet" data-ai-guide={`${guidePrefix}.fill-remaining`} data-ai-guide-label={uiText('补齐余下比例')} onClick={fillRemaining}>
                {ui`补齐余下 ${remaining}%`}
              </Button>
            )}
          </span>
        </span>
      )}
    </span>
  );
}
