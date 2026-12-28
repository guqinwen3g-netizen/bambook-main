import { uiText, ui, interfaceLocale } from '../../services/interfaceLanguage';
import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import { Card, CardButton, EmptyState, Icon, Tile } from './primitives';
import { toneAttr, type Tone } from './types';

export const MistDensityContext = React.createContext<'compact'|'default'|'comfy'>('default');

/* ───────────── DataTable ───────────── */
export type Column<T> = {
  key: string;
  header: React.ReactNode;
  /** CSS grid 宽度，如 'minmax(200px,2fr)'、'112px'。默认 '1fr' */
  width?: string;
  align?: 'left' | 'right';
  render: (row: T, index: number) => React.ReactNode;
  /** 为 true 时跳过单元格级 uiText() 翻译（用于客户名、供应商名、原料名、单号等真实业务实体文本） */
  preserveCell?: boolean;
  /** 提供则表头可点击排序 */
  sortValue?: (row: T) => string | number | null | undefined;
  /** 窄屏(≤760)或表格自身放不下全部列时优先隐藏该列（次要列） */
  hideOnMobile?: boolean;
};
export type DataTableSort = { key: string; dir: 'asc' | 'desc' };
export type DataTableProps<T> = {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  selectedKey?: string | null;
  onRowClick?: (row: T) => void;
  onRowDoubleClick?: (row: T) => void;
  density?: 'compact' | 'default' | 'comfy';
  empty?: React.ReactNode;
  footer?: React.ReactNode;
  loading?: boolean;
  /** 表格最小宽度，超出横向滚动 */
  minWidth?: number;
  ariaLabel?: string;
  /** 受控排序状态；传入时由外部维护（配合 onSortChange） */
  sort?: DataTableSort | null;
  /** 排序变化回调；受控与非受控模式均会在用户切换排序时触发 */
  onSortChange?: (next: DataTableSort | null) => void;
  /** 为 true 时 DataTable 不再对当前 rows 做二次排序（适用于外部已全量排序后再分页传入 slice） */
  sortRowsExternally?: boolean;
};
/** 行内控件（按钮、链接、输入）与经 portal 冒泡上来的浮层点击只交给控件本身，不再触发整行点击。 */
const ROW_CONTROLS = 'a,button,input,select,textarea,label,summary,.mist-tip-wrap,[role="button"],[role="checkbox"],[role="switch"],[role="radio"],[role="menuitem"],[role="option"],[role="combobox"],[role="link"],[contenteditable="true"]';
export function rowEventFromControl(event: React.SyntheticEvent<HTMLElement>): boolean {
  const row = event.currentTarget, target = event.target as Element | null;
  if (!target || !row.contains(target)) return true;
  const control = target.closest?.(ROW_CONTROLS);
  return !!control && control !== row && row.contains(control);
}
const ZH_COLLATOR = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });
const CSS_HIDDEN_COL_LIMIT = 24;
const OVERFLOW_SAMPLE_LIMIT = 32;
function isMissingSortValue(v: string | number | null | undefined): v is null | undefined | number {
  return v == null || (typeof v === 'number' && !Number.isFinite(v));
}
function compareSortValues(x: string | number | null | undefined, y: string | number | null | undefined, dir: 1 | -1): number {
  const xMissing = isMissingSortValue(x);
  const yMissing = isMissingSortValue(y);
  if (xMissing || yMissing) return xMissing === yMissing ? 0 : xMissing ? 1 : -1;
  if (typeof x === 'number' && typeof y === 'number') return (x > y ? 1 : x < y ? -1 : 0) * dir;
  return ZH_COLLATOR.compare(String(x), String(y)) * dir;
}
/** 复用 DataTable 既有的 ZH_COLLATOR 与 Schwartzian sortValue 逻辑对全量行排序（不修改原数组）。 */
export function sortTableRows<T>(
  rows: readonly T[],
  columns: readonly Pick<Column<T>, 'key' | 'sortValue'>[],
  sort: DataTableSort | null,
): T[] {
  if (!sort) return rows.slice();
  const col = columns.find(c => c.key === sort.key);
  if (!col?.sortValue) return rows.slice();
  const dir: 1 | -1 = sort.dir === 'asc' ? 1 : -1;
  const keyed = rows.map(row => ({ row, value: col.sortValue!(row) }));
  keyed.sort((a, b) => compareSortValues(a.value, b.value, dir));
  return keyed.map(item => item.row);
}
function nextSortForColumn(current: DataTableSort | null, key: string): DataTableSort | null {
  return current?.key === key ? (current.dir === 'asc' ? { key, dir: 'desc' } : null) : { key, dir: 'asc' };
}
function isMobileViewport(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 760px)').matches;
}
/**
 * 通用数据表（div grid 实现，行可整行点击）。
 * - 选中行 = 强调色浅底 + 左侧 3px 指示条（不是描边）。
 * - 行之间唯一 1px 分隔线。
 */
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  selectedKey,
  onRowClick,
  onRowDoubleClick,
  density: explicitDensity,
  empty,
  footer,
  loading,
  minWidth,
  ariaLabel,
  sort: controlledSort,
  onSortChange,
  sortRowsExternally,
}: DataTableProps<T>) {
  const inheritedDensity = React.useContext(MistDensityContext);
  const density = explicitDensity ?? inheritedDensity;
  const locale = interfaceLocale();
  const sortSelectId = React.useId();
  const isSortControlled = controlledSort !== undefined;
  const [internalSort, setInternalSort] = React.useState<DataTableSort | null>(null);
  const sort = isSortControlled ? controlledSort : internalSort;
  const updateSort = React.useCallback((next: DataTableSort | null) => {
    if (!isSortControlled) setInternalSort(next);
    onSortChange?.(next);
  }, [isSortControlled, onSortChange]);
  React.useEffect(() => {
    if (!isSortControlled && internalSort && !columns.some(c => c.key === internalSort.key && c.sortValue)) setInternalSort(null);
  }, [isSortControlled, columns, internalSort]);
  const cols = columns.map(c => fitTrack(c.width)).join(' ');
  const colFitSignature = columns.map(c => `${c.key}:${c.width || ''}:${c.hideOnMobile ? 1 : 0}`).join('|');
  const columnsRef = React.useRef(columns);
  columnsRef.current = columns;
  const tableRef = React.useRef<HTMLDivElement>(null);
  const fitRef = React.useRef<((force?: boolean) => void) | null>(null);
  const fitDepsRef = React.useRef<{ key: string; rows: T[]; columns: Column<T>[] } | null>(null);
  const fitDepsKey = `${colFitSignature}|${rows.length}|${loading ? 1 : 0}|${density}|${locale}`;
  // 自适应：按表格自身宽度（而非视口）判断能否放下全部列。放不下 → 先隐藏次要列 → 仍放不下 → 卡片式堆叠。
  // 只改 data-fit 属性，不触发 React 重渲染；minWidth 表格是设计好的表内横向滚动，不参与。
  React.useLayoutEffect(() => {
    const el = tableRef.current;
    if (!el || minWidth) return;
    let lastWidth = -1;
    let lastMobile = isMobileViewport();
    let hasFallbackHidden = false;
    const fit = (force = false) => {
      const width = el.clientWidth;
      const mobile = isMobileViewport();
      if (!force && width === lastWidth && mobile === lastMobile) return;
      lastWidth = width;
      lastMobile = mobile;
      if (el.dataset.fit !== 'full') el.dataset.fit = 'full';
      if (el.style.getPropertyValue('--mist-cols-fit')) el.style.removeProperty('--mist-cols-fit');
      if (el.hasAttribute('data-hidden-cols')) el.removeAttribute('data-hidden-cols');
      if (hasFallbackHidden) {
        clearFallbackHidden(el);
        hasFallbackHidden = false;
      }
      const currentCols = columnsRef.current;
      const sampledRows = collectSampledTableRows(el);
      const mobileStackCheck = (visibleCount: number) => width > 0 && mobile && visibleCount >= 3;
      if (!tableOverflows(sampledRows) && !mobileStackCheck(currentCols.length)) return;
      // 次要列从右往左逐列隐藏，放得下就停：尽量保留信息，而不是一次隐藏全部次要列。
      const hideable = currentCols.map((c, i) => c.hideOnMobile ? i : -1).filter(i => i >= 0).reverse();
      const hidden = new Set<number>();
      const cssHidden: number[] = [];
      if (hideable.length) el.dataset.fit = 'compact';
      for (const index of hideable) {
        hidden.add(index);
        el.style.setProperty('--mist-cols-fit', currentCols.filter((_, i) => !hidden.has(i)).map(c => fitTrack(c.width)).join(' '));
        if (index < CSS_HIDDEN_COL_LIMIT) {
          cssHidden.push(index);
          el.setAttribute('data-hidden-cols', cssHidden.join(' '));
        } else {
          markFallbackHiddenCol(el, index);
          hasFallbackHidden = true;
        }
        if (!tableOverflows(sampledRows) && !mobileStackCheck(currentCols.length - hidden.size)) return;
      }
      el.dataset.fit = 'stack';
    };
    fitRef.current = fit;
    fit(true);
    const mql = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 760px)')
      : null;
    const onMediaChange = () => fit(false);
    mql?.addEventListener?.('change', onMediaChange);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => fit(false)) : null;
    ro?.observe(el);
    return () => {
      fitRef.current = null;
      ro?.disconnect();
      mql?.removeEventListener?.('change', onMediaChange);
    };
  }, [minWidth]);
  React.useLayoutEffect(() => {
    if (minWidth || !tableRef.current) return;
    const prev = fitDepsRef.current;
    if (prev && prev.key === fitDepsKey && prev.rows === rows && prev.columns === columns) return;
    fitDepsRef.current = { key: fitDepsKey, rows, columns };
    if (!prev) return;
    fitRef.current?.(true);
  }, [minWidth, fitDepsKey, rows, columns]);
  const sorted = React.useMemo(() => {
    if (sortRowsExternally || !sort) return rows;
    return sortTableRows(rows, columns, sort);
  }, [rows, sort, columns, sortRowsExternally]);
  const columnHeaders = columns.map(c => uiText(c.header));
  const columnLabels = columns.map((c, ci) => (typeof c.header === 'string' && c.header ? (columnHeaders[ci] as string) : undefined));
  const sortableColumns = columns.map((c, ci) => ({ col: c, label: typeof c.header === 'string' ? (columnHeaders[ci] as string) : c.key })).filter(item => !!item.col.sortValue);
  const activeSortEntry = sort ? sortableColumns.find(item => item.col.key === sort.key) : undefined;
  const activeSort = activeSortEntry ? sort : null;
  const activeSortLabel = activeSortEntry ? activeSortEntry.label : '';
  const style = { ['--mist-cols' as string]: cols } as React.CSSProperties;
  const sortLabelText = !minWidth && sortableColumns.length > 0 ? uiText('排序') : '';
  const sortBar = !minWidth && sortableColumns.length > 0 ? (
    <div className="mist-table-sort" role="group" aria-label={sortLabelText}>
      <label htmlFor={sortSelectId} className="mist-table-sort-label">{sortLabelText}</label>
      <select
        id={sortSelectId}
        className="mist-table-sort-select"
        value={activeSort?.key ?? ''}
        onChange={e => {
          const key = e.target.value;
          updateSort(key ? { key, dir: 'asc' } : null);
        }}
      >
        <option value="">—</option>
        {sortableColumns.map(({ col, label }) => (
          <option key={col.key} value={col.key}>{label}</option>
        ))}
      </select>
      {activeSort && (
        <button
          type="button"
          className="mist-table-sort-dir"
          aria-label={`${sortLabelText}: ${activeSortLabel} ${activeSort.dir === 'asc' ? '↑' : '↓'}`}
          aria-pressed={activeSort.dir === 'desc'}
          onClick={() => updateSort({ key: activeSort.key, dir: activeSort.dir === 'asc' ? 'desc' : 'asc' })}
        >
          <Icon icon={activeSort.dir === 'asc' ? ArrowUp : ArrowDown} size="xs" />
        </button>
      )}
    </div>
  ) : null;
  const body = (
    <div ref={tableRef} className="mist-table" role="table" aria-label={uiText(ariaLabel)} aria-busy={loading || undefined} style={style}>
      <div className="mist-thead" role="row">
        {columns.map((c, ci) => c.sortValue
          ? <button key={c.key} type="button" role="columnheader" aria-sort={activeSort?.key === c.key ? (activeSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} className={c.align === 'right' ? 'mist-cell-r' : undefined} data-hide-sm={c.hideOnMobile || undefined} data-col={ci}
              onClick={() => updateSort(nextSortForColumn(activeSort, c.key))}>
              {columnHeaders[ci]}<Icon icon={activeSort?.key === c.key ? (activeSort.dir === 'asc' ? ArrowUp : ArrowDown) : ChevronsUpDown} size="xs" />
            </button>
          : <span key={c.key} role="columnheader" className={c.align === 'right' ? 'mist-cell-r' : undefined} data-hide-sm={c.hideOnMobile || undefined} data-col={ci}>{columnHeaders[ci]}</span>)}
      </div>
      {loading ? Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="mist-tr" role="row">{columns.map((c, ci) => <span key={c.key} role="cell" data-hide-sm={c.hideOnMobile || undefined} data-col={ci}><span className="mist-skel" style={{ width: '70%' }} /></span>)}</div>
      )) : sorted.length === 0 ? (
        <div className="mist-tr mist-tr-empty" role="row"><div role="cell">{empty ?? <EmptyState title="暂无数据" compact />}</div></div>
      ) : sorted.map((r, i) => {
        const k = rowKey(r);
        return (
          <div key={k} className="mist-tr" role="row" data-density={density === 'default' ? undefined : density}
            data-clickable={onRowClick ? true : undefined} data-selected={selectedKey != null && k === selectedKey ? 'true' : undefined}
            tabIndex={onRowClick ? 0 : undefined}
            onClick={onRowClick ? e => { if (!rowEventFromControl(e)) onRowClick(r); } : undefined}
            onDoubleClick={onRowDoubleClick ? e => { if (!rowEventFromControl(e)) onRowDoubleClick(r); } : undefined}
            onKeyDown={onRowClick ? e => {
              if (e.target !== e.currentTarget) return;
              if (e.key === 'Enter' || e.key === ' ') {
                if (e.key === ' ') e.preventDefault();
                (onRowDoubleClick ?? onRowClick)(r);
              }
            } : undefined}>
            {columns.map((c, ci) => <div key={c.key} role="cell" className={c.align === 'right' ? 'mist-cell-r' : undefined} data-hide-sm={c.hideOnMobile || undefined} data-col={ci} data-label={columnLabels[ci]} style={{ minWidth: 0 }}>{c.preserveCell ? c.render(r, i) : uiText(c.render(r, i))}</div>)}
          </div>
        );
      })}
      {footer && <div className="mist-tfoot">{footer}</div>}
    </div>
  );
  return minWidth ? <div className="mist-table-scroll" data-mist-scroll="x" style={{ ['--mist-table-min' as string]: `${minWidth}px` }}>{body}</div> : <>{sortBar}{body}</>;
}

/** 列宽 → grid 轨道。fr 列允许收缩但保留可读的最小宽度（放不下时由 DataTable 降级为隐藏次要列/堆叠，而不是撑宽页面）。 */
export function fitTrack(width?: string) {
  const w = (width || '1fr').trim();
  return /^\d*\.?\d+fr$/.test(w) ? `minmax(var(--mist-col-min, 96px), ${w})` : w;
}
/** 清除所有已标记的 data-fit-hidden（不依赖旧列号，防止删列或重排后残留）。 */
function clearFallbackHidden(el: HTMLElement) {
  el.querySelectorAll<HTMLElement>(':scope > :is(.mist-thead, .mist-tr) > [data-fit-hidden]').forEach(cell => {
    cell.removeAttribute('data-fit-hidden');
  });
}
/** 超出 CSS 预设列数上限时，仅对指定列补 data-fit-hidden。 */
function markFallbackHiddenCol(el: HTMLElement, col: number) {
  el.querySelectorAll<HTMLElement>(`:scope > :is(.mist-thead, .mist-tr) > [data-col="${col}"]`).forEach(cell => {
    cell.setAttribute('data-fit-hidden', '');
  });
}
/** 收集表头与代表性数据行（<=32 行全检，大表按首/尾/均匀抽样），避免每次隐藏列都全表强制布局。 */
function collectSampledTableRows(el: HTMLElement): HTMLElement[] {
  let header: HTMLElement | null = null;
  const dataRows: HTMLElement[] = [];
  for (const child of el.children) {
    const row = child as HTMLElement;
    if (row.classList.contains('mist-thead')) header = row;
    else if (row.classList.contains('mist-tr')) dataRows.push(row);
  }
  const result: HTMLElement[] = [];
  if (header) result.push(header);
  if (dataRows.length <= OVERFLOW_SAMPLE_LIMIT) {
    for (const row of dataRows) result.push(row);
    return result;
  }
  const indices = new Set<number>();
  const headCount = 12;
  const tailCount = 4;
  for (let i = 0; i < headCount; i++) indices.add(i);
  for (let i = dataRows.length - tailCount; i < dataRows.length; i++) indices.add(i);
  const middleSlots = OVERFLOW_SAMPLE_LIMIT - headCount - tailCount;
  const middleSpan = dataRows.length - headCount - tailCount;
  for (let i = 0; i < middleSlots; i++) {
    indices.add(headCount + Math.floor(((i + 0.5) * middleSpan) / middleSlots));
  }
  const sortedIndices = Array.from(indices).sort((a, b) => a - b);
  for (const idx of sortedIndices) result.push(dataRows[idx]);
  return result;
}
function tableOverflows(rows: HTMLElement[]) {
  for (const row of rows) {
    if (row.offsetParent === null) continue;
    if (row.scrollWidth > row.clientWidth + 1) return true;
  }
  return false;
}

/* ───────────── Sparkline ───────────── */
export function Sparkline({ points, width = 96, height = 28, tone = 'accent' }: { points: number[]; width?: number; height?: number; tone?: 'accent' | 'ok' | 'warn' | 'bad' }) {
  const id = React.useId().replace(/:/g, '');
  const finitePoints = points.filter(p => Number.isFinite(p));
  if (finitePoints.length < 2) return null;
  const max = Math.max(...finitePoints), min = Math.min(...finitePoints);
  const xy = finitePoints.map((p, i) => [i * (width / (finitePoints.length - 1)), height - 3 - ((p - min) / (max - min || 1)) * (height - 8)]);
  const d = xy.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  const color = `var(--mist-${tone})`;
  return (
    <svg className="mist-spark" viewBox={`0 0 ${width} ${height}`} aria-hidden>
      <defs><linearGradient id={`sg${id}`} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={color} stopOpacity=".22" /><stop offset="1" stopColor={color} stopOpacity="0" /></linearGradient></defs>
      <path d={`${d} L${width} ${height} L0 ${height}Z`} fill={`url(#sg${id})`} />
      <path d={d} fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/* ───────────── StatCard ───────────── */
export type StatCardProps = { icon: LucideIcon; label: React.ReactNode; value: React.ReactNode; unit?: React.ReactNode; delta?: { text: string; dir: 'up' | 'down' | 'bad' }; preserveDelta?: boolean; foot?: React.ReactNode; spark?: number[]; onClick?: () => void };
/** 统计卡：大数字用 light 字重。整卡可点 → 跳到对应列表；未传 onClick 时渲染为只读卡片。 */
export function StatCard({ icon, label, value, unit, delta, preserveDelta = false, foot, spark, onClick }: StatCardProps) {
  const content = (
    <>
      <div className="mist-stat-top"><Tile icon={icon} size="sm" />{uiText(label)}{delta && <span className="mist-stat-delta" data-dir={delta.dir}>{preserveDelta ? delta.text : uiText(delta.text)}</span>}</div>
      <div className="mist-stat-v">{value}{unit && <small>{uiText(unit)}</small>}</div>
      <div className="mist-stat-foot"><span>{uiText(foot)}</span>{spark && <Sparkline points={spark} />}</div>
    </>
  );
  return onClick
    ? <CardButton className="mist-stat" onClick={onClick}>{content}</CardButton>
    : <Card className="mist-stat">{content}</Card>;
}
export function StatGrid({ cols = 4, children }: { cols?: number; children: React.ReactNode }) {
  return <section className="mist-stats" style={{ ['--mist-stat-cols' as string]: cols }}>{uiText(children)}</section>;
}

/* ───────────── Pipeline (阶段筛选) ───────────── */
export type PipelineItem<V extends string | number> = { value: V; label: React.ReactNode; count: number; color: string };
/** 阶段漏斗筛选：一排卡片显示每个阶段的数量，点击筛选。color 用 token，如 'var(--mist-warn)' */
export function Pipeline<V extends string | number>({ items, value, onChange }: { items: PipelineItem<V>[]; value: V; onChange: (v: V) => void }) {
  return (
    <div className="mist-pipeline" style={{ ['--mist-pipe-cols' as string]: items.length }}>
      {items.map(it => <button key={String(it.value)} type="button" aria-pressed={it.value === value} onClick={() => onChange(it.value)}><small><i style={{ background: it.color }} />{uiText(it.label)}</small><b>{it.count}</b></button>)}
    </div>
  );
}

/* ───────────── Donut ───────────── */
export type DonutSlice = { label: React.ReactNode; value: number; color: string; display?: React.ReactNode };
/** 环形占比图 + 图例。第一段为主值，中心显示其百分比。 */
export function Donut({ slices, centerLabel, caption }: { slices: DonutSlice[]; centerLabel?: string; caption?: React.ReactNode }) {
  const safeValues = slices.map(x => (Number.isFinite(x.value) ? Math.max(0, x.value) : 0));
  const total = safeValues.reduce((s, v) => s + v, 0) || 1;
  let offset = 25;
  const firstValue = safeValues.length > 0 ? safeValues[0] : 0;
  const main = Math.round(firstValue / total * 100);
  const localizedCenterLabel = centerLabel ? uiText(centerLabel) : undefined;
  const donutAriaLabel = localizedCenterLabel ? `${localizedCenterLabel} ${main}%` : `${main}%`;
  return (
    <div className="mist-donut">
      <svg viewBox="0 0 42 42" role="img" aria-label={donutAriaLabel}>
        <circle cx="21" cy="21" r="15.9" fill="none" stroke="var(--mist-sunken)" strokeWidth="5" />
        {slices.map((s, i) => {
          const pct = safeValues[i] / total * 100;
          const el = <circle key={i} cx="21" cy="21" r="15.9" fill="none" stroke={s.color} strokeWidth="5" strokeDasharray={`${pct} ${100 - pct}`} strokeDashoffset={offset} strokeLinecap={i === 0 ? 'round' : undefined} />;
          offset -= pct;
          return s.color === 'transparent' ? null : el;
        })}
        <text x="21" y="22.5" textAnchor="middle" fontSize="7" fill="var(--mist-ink)" fontFamily="Urbanist" fontWeight="300">{main}%</text>
        {localizedCenterLabel && <text x="21" y="28" textAnchor="middle" fontSize="2.8" fill="var(--mist-ink-3)">{localizedCenterLabel}</text>}
      </svg>
      <div className="mist-legend">
        {slices.map((s, i) => <div key={i}><i style={{ background: s.color === 'transparent' ? 'var(--mist-fill-2)' : s.color }} />{uiText(s.label)}<b>{s.display ?? (Number.isFinite(s.value) ? s.value.toLocaleString() : '—')}</b></div>)}
        {caption && <div className="mist-muted" style={{ fontSize: 12 }}>{uiText(caption)}</div>}
      </div>
    </div>
  );
}

/* ───────────── Tone → CSS 色（图表用）───────────── */
export const toneColor = (t: Tone) => t === 'neutral' ? 'var(--mist-ink-4)' : `var(--mist-${t})`;
export { toneAttr };
