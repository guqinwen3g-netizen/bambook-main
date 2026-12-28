import { uiText, ui } from '../../services/interfaceLanguage';
import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { ArrowRight, ArrowUpRight, Check, ChevronLeft, ChevronRight, MessageSquare, RefreshCw } from 'lucide-react';
import { MistMark } from './MistMark';
import { AIBadge, Avatar, AvatarStack, Card, CardHeader, Icon, IconButton, Pill, Tile } from './primitives';
import { toneAttr, type StepState, type Tone } from './types';

/* ═════════ 页面级 ═════════ */

/** 焦点大卡：首页/工作台「当前最该做的一件事」。一页最多一个。 */
export function HeroFocus({ tag = '当前焦点', meta, title, preserveTitle = false, description, preserveDescription = false, media, preserveMediaAlt = false, steps, actions, className }: {
  tag?: React.ReactNode; meta?: React.ReactNode[]; title: React.ReactNode; preserveTitle?: boolean; description?: React.ReactNode; preserveDescription?: boolean;
  media?: { src: string; alt: string }; preserveMediaAlt?: boolean; steps?: Array<{ label: string; state: StepState }>; actions?: React.ReactNode; className?: string;
}) {
  return (
    <article className={`mist-hero ${className ?? ''}`}>
      <MistMark className="mist-hero-ring" />
      {media && <img className="mist-hero-media" src={media.src} alt={preserveMediaAlt ? media.alt : uiText(media.alt)} />}
      <div className="mist-hero-meta"><span className="mist-hero-tag">{uiText(tag)}</span>{meta?.map((m, i) => <React.Fragment key={i}>{i > 0 && <span>·</span>}<span>{m}</span></React.Fragment>)}</div>
      <h2>{preserveTitle ? title : uiText(title)}</h2>
      {description && <p className="mist-hero-desc">{preserveDescription ? description : uiText(description)}</p>}
      {steps && <div className="mist-hero-steps">{steps.map((s, i) => <div key={i} data-s={s.state === 'todo' ? undefined : s.state}><i />{uiText(s.label)}</div>)}</div>}
      {actions && <div className="mist-hero-cta">{actions}</div>}
    </article>
  );
}

/** AI 今日简报：小竹总结的 3–5 条要点 + 提问入口。 */
export function AIBrief({ icon, title = '今日简报', sub, items, onAsk, askPlaceholder = '问问这些事的来龙去脉…', onRefresh, refreshing, refreshDisabled, refreshTitle, className }: {
  icon: LucideIcon; title?: React.ReactNode; sub?: React.ReactNode; className?: string;
  items: Array<{ strong: React.ReactNode; text: React.ReactNode; onClick?: () => void }>;
  onAsk?: () => void; askPlaceholder?: string; onRefresh?: () => void; refreshing?: boolean; refreshDisabled?: boolean; refreshTitle?: string;
}) {
  return (
    <Card tone="ai" className={`mist-brief ${className ?? ''}`}>
      <CardHeader
        leading={<AIBadge icon={icon} />}
        title={uiText(title)}
        sub={uiText(sub)}
        tools={onRefresh ? <IconButton size="sm" icon={RefreshCw} label={uiText('刷新简报')} title={refreshTitle ?? uiText('刷新简报')} disabled={Boolean(refreshing || refreshDisabled)} onClick={onRefresh} /> : undefined}
      />
      <ul>{items.map((it, i) => { const content=<><span className="mist-brief-n">{uiText(i + 1)}</span><span><b>{it.strong}</b> {it.text}</span></>; return <li key={i}>{it.onClick?<button type="button" onClick={it.onClick}>{content}</button>:<div className="mist-brief-static">{content}</div>}</li>; })}</ul>
      {onAsk && <button type="button" className="mist-brief-ask" onClick={onAsk}><Icon icon={MessageSquare} size="sm" />{uiText(askPlaceholder)}<span className="mist-send"><Icon icon={ArrowUpRight} size="sm" /></span></button>}
    </Card>
  );
}

export type TaskItem = { id: string; when: string; urgent?: boolean; title: React.ReactNode; meta?: React.ReactNode; status?: { tone: Tone; label: string }; people?: Array<{ name: string; tone?: Tone }> };
/** 待办列表：时间 / 标题+来源 / 状态 / 参与人 / 箭头。 */
export function TaskList({ items, onOpen }: { items: TaskItem[]; onOpen: (t: TaskItem) => void }) {
  return (
    <div className="mist-tasks">{items.map(t => (
      <button key={t.id} type="button" className="mist-task" onClick={() => onOpen(t)}>
        <span className="mist-task-when" data-urgent={t.urgent || undefined}>{uiText(t.when)}</span>
        <div style={{ minWidth: 0 }}><div className="mist-task-t">{t.title}</div>{t.meta && <div className="mist-task-d">{t.meta}</div>}</div>
        {t.status ? <Pill tone={t.status.tone}>{t.status.label}</Pill> : <span />}
        {t.people ? <AvatarStack people={t.people} /> : <span />}
        <span className="mist-go"><Icon icon={ArrowRight} size="sm" /></span>
      </button>
    ))}</div>
  );
}

/** 周条 */
export function WeekStrip({ days, value, onChange }: { days: Array<{ key: string; weekday: string; day: number; dots: number }>; value: string; onChange: (k: string) => void }) {
  return <div className="mist-week">{days.map(d => <button key={d.key} type="button" aria-pressed={d.key === value} onClick={() => onChange(d.key)}><span>{uiText(d.weekday)}</span><b>{d.day}</b><span className="mist-week-dots">{Array.from({ length: Math.min(d.dots, 3) }, (_, i) => <i key={i} />)}</span></button>)}</div>;
}
/** 日程列表。tone: 默认强调色 / ai 紫藤 / mute 灰 / warn 黄 */
export function Agenda({ events }: { events: Array<{ time: string; title: React.ReactNode; meta?: React.ReactNode; tone?: 'ai' | 'mute' | 'warn' }> }) {
  return <div className="mist-agenda">{events.map((e, i) => <div key={i} className="mist-ev"><span className="mist-ev-tm">{e.time}</span><div className="mist-ev-box" data-tone={e.tone}><b>{e.title}</b>{e.meta && <small>{e.meta}</small>}</div></div>)}</div>;
}

/* ═════════ 详情页 ═════════ */

/** 详情页身份行：缩略图 + 元信息 + 大标题 + 右侧关键人/日期/状态。 */
export function IdentityHeader({ thumb, meta, title, preserveTitle = false, facts, actions }: { thumb?: React.ReactNode; meta?: React.ReactNode[]; title: React.ReactNode; preserveTitle?: boolean; facts?: Array<{ label: React.ReactNode; value: React.ReactNode }>; actions?: React.ReactNode }) {
  return (
    <section className="mist-idrow">
      {thumb}
      <div className="mist-idrow-ttl">
        {meta && <div className="mist-idrow-meta">{meta.map((m, i) => <React.Fragment key={i}>{i > 0 && <i />}<span>{m}</span></React.Fragment>)}</div>}
        <h1 className="mist-h1">{preserveTitle ? title : uiText(title)}</h1>
      </div>
      <div className="mist-idrow-people">{facts?.map((f, i) => <div key={i}><small>{uiText(f.label)}</small><b>{f.value}</b></div>)}{actions && <div className="mist-idrow-actions">{actions}</div>}</div>
    </section>
  );
}

/** 阶段步进条（横向）：done 浅色勾、now 实心强调色、todo 灰、blocked 红。 */
export function Stepper({ steps, onSelect, ariaLabel = '阶段' }: { steps: Array<{ label: string; state: StepState; caption?: string }>; onSelect?: (index: number) => void; ariaLabel?: string }) {
  const cap = { done: '已完成', now: '进行中', todo: '未开始', blocked: '受阻' } as const;
  return (
    <Card as="nav" className="mist-stepper" data-mist-scroll="x" aria-label={uiText(ariaLabel)} style={{ ['--mist-steps' as string]: steps.length }}>
      {steps.map((s, i) => (
        <button key={i} type="button" className="mist-step" data-state={s.state === 'todo' ? undefined : s.state} aria-current={s.state === 'now' ? 'step' : undefined} onClick={() => onSelect?.(i)}>
          <span className="mist-step-k">{s.state === 'done' ? <Icon icon={Check} size="sm" /> : String(i + 1).padStart(2, '0')}</span>
          <span><b>{uiText(s.label)}</b><small>{uiText(s.caption ?? cap[s.state])}</small></span>
        </button>
      ))}
    </Card>
  );
}

/** 竖向步骤（创建向导、设置分区导航）。 */
export function VerticalSteps({ steps, current, onSelect, mode = 'step', ariaLabel }: { steps: Array<{ id: string; label: string; done?: boolean; icon?: LucideIcon; guideKey?: string; guideLabel?: string }>; current: string; onSelect: (id: string) => void; mode?: 'step' | 'page'; ariaLabel?: string }) {
  const selected=React.useRef<HTMLButtonElement>(null);
  React.useEffect(()=>{
    const reveal=()=>{const button=selected.current,rail=button?.parentElement;if(!button||!rail||rail.scrollWidth<=rail.clientWidth)return;const item=button.getBoundingClientRect(),box=rail.getBoundingClientRect();rail.scrollLeft=Math.max(0,Math.min(rail.scrollWidth-rail.clientWidth,rail.scrollLeft+item.left-box.left-(rail.clientWidth-item.width)/2));};
    reveal();window.addEventListener('resize',reveal);return()=>window.removeEventListener('resize',reveal);
  },[current]);
  return (
    <Card as="nav" className="mist-vsteps" data-mist-scroll="x" aria-label={ariaLabel ? uiText(ariaLabel) : undefined}>
      {steps.map((s, i) => (
        <button ref={s.id===current?selected:undefined} key={s.id} type="button" aria-current={s.id === current ? mode : undefined} data-state={s.done ? 'done' : undefined} data-ai-guide={s.guideKey} data-ai-guide-label={s.guideKey ? uiText(s.guideLabel || s.label) : undefined} onClick={() => onSelect(s.id)}>
          {mode === 'step' ? <span className="mist-step-k">{s.done && s.id !== current ? <Icon icon={Check} size="xs" /> : i + 1}</span> : s.icon && <Icon icon={s.icon} size="sm" />}
          {uiText(s.label)}
        </button>
      ))}
    </Card>
  );
}

/** 流程节点（订单履约 / 出运 / 审批链）。 */
export function FlowSteps({ nodes }: { nodes: Array<{ label: string; caption?: string; icon: LucideIcon; state: StepState }> }) {
  return (
    <div className="mist-flow" data-mist-scroll="x">{nodes.map((n, i) => (
      <React.Fragment key={i}>
        {i > 0 && <span className="mist-flow-bar" data-done={n.state === 'done' || n.state === 'now' ? true : undefined} />}
        <div className="mist-flow-node" data-state={n.state === 'todo' ? undefined : n.state}>
          <span className="mist-flow-k"><Icon icon={n.state === 'done' ? Check : n.icon} /></span><b>{uiText(n.label)}</b>{n.caption && <small>{uiText(n.caption)}</small>}
        </div>
      </React.Fragment>
    ))}</div>
  );
}

export type TimelineEvent = { who: string; tone?: Tone; avatar?: string; when: string; text: React.ReactNode; attachment?: { icon: LucideIcon; name: string } };
/** 动态时间线（操作日志、沟通记录）。 */
export function Timeline({ events }: { events: TimelineEvent[] }) {
  return (
    <div className="mist-timeline">{events.map((e, i) => (
      <div key={i} className="mist-tl">
        <Avatar name={e.avatar ?? e.who} tone={e.tone} size="sm" />
        <div><b>{e.who}</b> <small>· {e.when}</small><div className="mist-tl-text">{e.text}</div>{e.attachment && <div className="mist-tl-att"><Icon icon={e.attachment.icon} size="sm" />{e.attachment.name}</div>}</div>
      </div>
    ))}</div>
  );
}

/** 核对清单（出运准备、上线检查）。note 可标红（tone='bad'）。 */
export function Checklist({ items, onToggle }: { items: Array<{ label: React.ReactNode; done: boolean; note?: React.ReactNode; noteTone?: 'bad' }>; onToggle?: (index: number) => void }) {
  const id = React.useId();
  return (
    <div className="mist-checklist">{items.map((it, i) => (
      <div key={i} data-done={it.done || undefined}>
        <button type="button" id={`${id}-${i}`} className="mist-checklist-bx" role="checkbox" aria-checked={it.done} aria-label={uiText(typeof it.label === 'string' ? it.label : undefined)} onClick={() => onToggle?.(i)} disabled={!onToggle}>{it.done && <Icon icon={Check} size="xs" />}</button>
        {/* The label forwards clicks to the box, so the whole item text is a target. */}
        <label htmlFor={`${id}-${i}`} data-toggle={onToggle ? '' : undefined}>{uiText(it.label)}</label>{it.note && <small data-tone={it.noteTone}>{it.note}</small>}
      </div>
    ))}</div>
  );
}

export type Measurement = { point: string; standard: number; actual: number; tolerance: number };
/** QC 测量事实：标准 / 实测 / 公差条 / 偏差；超半公差提示关注，超出提示偏差。支持零公差和逐行不同公差；不推导总体 QC 结论。 */
export function MeasurementTable({ rows, unit = 'cm' }: { rows: Measurement[]; unit?: string }) {
  const tol = rows[0]?.tolerance;
  const sameTolerance = Number.isFinite(tol) && tol >= 0 && rows.every(row => Number.isFinite(row.tolerance) && row.tolerance === tol);
  const tolHeader = sameTolerance
    ? ui`公差 ±${Number.isInteger(tol) ? tol.toFixed(1) : String(tol)}${unit}`
    : unit
      ? ui`公差（${unit}）`
      : uiText('公差');
  return (
    <div className="mist-measure">
      <div className="mist-measure-row" data-head><span>{uiText("部位")}</span><span>{uiText("标准")}</span><span>{uiText("实测")}</span><span>{tolHeader}</span><span style={{ textAlign: 'right' }}>{uiText("偏差")}</span></div>
      {!rows.length && <div className="mist-measure-row"><span className="mist-muted" style={{ gridColumn: '1 / -1' }}>{uiText("暂无测量记录")}</span></div>}
      {rows.map((r, index) => {
        const hasStd = Number.isFinite(r.standard);
        const hasAct = Number.isFinite(r.actual);
        const hasTol = Number.isFinite(r.tolerance) && r.tolerance >= 0;
        const canCompare = hasStd && hasAct && hasTol;
        const raw = canCompare ? r.actual - r.standard : NaN;
        const epsilon = canCompare ? (r.tolerance === 0 ? 0 : Number.EPSILON * Math.max(1, Math.abs(r.standard), Math.abs(r.actual), r.tolerance) * 4) : 0;
        const dv = canCompare ? (Math.abs(raw) <= epsilon ? 0 : raw) : NaN;
        const tone = canCompare ? (Math.abs(dv) > r.tolerance + epsilon ? 'bad' : Math.abs(dv) > r.tolerance * .5 + epsilon ? 'warn' : undefined) : undefined;
        const offset = canCompare ? (r.tolerance === 0 ? (dv === 0 ? 0 : Math.sign(dv) * 48) : (dv / r.tolerance) * 20) : 0;
        const pos = canCompare && Number.isFinite(offset) ? Math.max(2, Math.min(98, 50 + offset)) : null;
        const toleranceLabel = hasTol ? ui`${r.point} 公差 ±${r.tolerance}${unit}` : ui`${r.point} 公差 —`;
        return (
          <div key={`${r.point}-${index}`} className="mist-measure-row">
            <span>{r.point}</span><span className="mist-muted mist-num">{hasStd ? r.standard.toFixed(1) : '—'}</span><span className="mist-num">{hasAct ? r.actual.toFixed(1) : '—'}</span>
            <span className="mist-tol" data-tone={tone} data-centered={pos !== null && dv === 0 || undefined} data-negative={pos !== null && dv < 0 || undefined} title={toleranceLabel} aria-label={toleranceLabel}>
              {pos !== null && <><span className="mist-tol-fill" style={{ left: `${Math.min(50, pos)}%`, width: `${Math.abs(pos - 50)}%` }} />
              <i data-tone={tone} style={{ left: `${pos}%` }} /></>}
            </span>
            <span className={`mist-measure-dv mist-num ${tone ? `mist-tone-${tone}` : ''}`}>{canCompare && Number.isFinite(dv) ? uiText((dv > 0 ? '+' : '') + dv.toFixed(1)) : '—'}</span>
          </div>
        );
      })}
    </div>
  );
}
export function SummaryNumbers({ items }: { items: Array<{ label: React.ReactNode; value: React.ReactNode; tone?: Tone }> }) {
  return <div className="mist-summary-nums">{items.map((it, i) => <div key={i}><small>{uiText(it.label)}</small><b className={it.tone ? `mist-tone-${it.tone}` : undefined}>{it.value}</b></div>)}</div>;
}

/** 关联对象列表（详情页右栏）。 */
export function RelatedList({ items }: { items: Array<{ icon: LucideIcon; title: React.ReactNode; sub?: React.ReactNode; preserveSub?: boolean; onClick?: () => void }> }) {
  return <div className="mist-related">{items.map((it, i) => <button key={i} type="button" onClick={it.onClick}><Tile icon={it.icon} /><span><b>{it.title}</b>{it.sub && <small>{it.preserveSub ? it.sub : uiText(it.sub)}</small>}</span><span className="mist-go"><Icon icon={ChevronRight} size="sm" /></span></button>)}</div>;
}

/** 版本选择（R1-A-1 / R2-A-2…）。 */
export function VersionPicker({ versions, value, onChange }: { versions: string[]; value: string; onChange: (v: string) => void }) {
  return <div className="mist-vers" role="group" aria-label={uiText("版本")}>{versions.map(v => <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>{v}</button>)}</div>;
}

/** 商品展台（抠图 + 浅色舞台）。 */
export function ObjectStage({ src, alt, preserveAlt = false, size, topLeft, topRight, caption, preserveCaption = false }: { src: string; alt: string; preserveAlt?: boolean; size?: 'md' | 'lg'; topLeft?: React.ReactNode; topRight?: React.ReactNode; caption?: React.ReactNode; preserveCaption?: boolean }) {
  return <div className="mist-stage" data-size={size === 'lg' ? 'lg' : undefined}><img key={src} src={src} alt={preserveAlt ? alt : uiText(alt)} />{topLeft && <span className="mist-stage-tl">{topLeft}</span>}{topRight && <span className="mist-stage-tr">{topRight}</span>}{caption && <span className="mist-stage-cap">{preserveCaption ? caption : uiText(caption)}</span>}</div>;
}

/** 单据汇总条（订单/发票/核销页顶部的 3–4 个大数字）。 */
export function SummaryBar({ items }: { items: Array<{ label: React.ReactNode; value: React.ReactNode; unit?: React.ReactNode; hint?: React.ReactNode; preserveHint?: boolean; hintTone?: Tone }> }) {
  return (
    <Card as="section" className="mist-sumbar" style={{ ['--mist-sum-cols' as string]: items.length }}>
      {items.map((it, i) => <div key={i}><small>{uiText(it.label)}</small><div className="mist-sumbar-big">{it.value}{it.unit && <small className="mist-muted">{uiText(it.unit)}</small>}</div>{it.hint && <div className={`mist-sumbar-hint ${it.hintTone ? `mist-tone-${it.hintTone}` : ''}`}>{it.preserveHint ? it.hint : uiText(it.hint)}</div>}</div>)}
    </Card>
  );
}

/* ═════════ 看板 ═════════ */
export type KanbanColumn<T> = { id: string; title: string; preserveTitle?: boolean; color: string; items: T[] };
/** 看板：支持拖拽改列（onMove）。renderCard 只渲染卡片内部内容。 */
export function Kanban<T>({ columns, itemKey, renderCard, onMove, canMove, onOpen }: { columns: KanbanColumn<T>[]; itemKey: (t: T) => string; renderCard: (t: T) => React.ReactNode; onMove?: (key: string, toColumn: string) => void; canMove?: (t: T) => boolean; onOpen?: (t: T) => void }) {
  const colTitle = (col: KanbanColumn<T>) => (col.preserveTitle ? col.title : uiText(col.title));
  const [drag, setDrag] = React.useState<string | null>(null);
  const dragRef = React.useRef<{ key: string; fromColumn: string } | null>(null);
  const cardRefs = React.useRef<Map<string, HTMLElement>>(new Map());
  const pendingFocusRef = React.useRef<{ key: string; toColumn: string; timer?: number } | null>(null);
  const [over, setOver] = React.useState<string | null>(null);
  const clearPendingFocus = React.useCallback(() => {
    const pending = pendingFocusRef.current;
    if (pending?.timer !== undefined) window.clearTimeout(pending.timer);
    pendingFocusRef.current = null;
  }, []);
  const schedulePendingFocus = React.useCallback((key: string, toColumn: string) => {
    clearPendingFocus();
    const timer = window.setTimeout(() => {
      if (pendingFocusRef.current?.key === key && pendingFocusRef.current?.toColumn === toColumn) {
        pendingFocusRef.current = null;
      }
    }, 0);
    pendingFocusRef.current = { key, toColumn, timer };
  }, [clearPendingFocus]);
  React.useEffect(() => clearPendingFocus, [clearPendingFocus]);
  React.useLayoutEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    const targetCol = columns.find(col => col.id === pending.toColumn);
    if (targetCol?.items.some(item => itemKey(item) === pending.key)) {
      const node = cardRefs.current.get(`${pending.toColumn}\0${pending.key}`);
      clearPendingFocus();
      if (node?.isConnected) node.focus();
    }
  }, [columns, itemKey, clearPendingFocus]);
  return (
    <div className="mist-kanban" data-mist-scroll="x" style={{ ['--mist-kb-cols' as string]: columns.length }}>
      {columns.map((c, colIndex) => {
        const prevCol = colIndex > 0 ? columns[colIndex - 1] : undefined;
        const nextCol = colIndex < columns.length - 1 ? columns[colIndex + 1] : undefined;
        const resolvedTitle = colTitle(c);
        return (
          <section key={c.id} className="mist-kb-col" aria-label={resolvedTitle} data-over={over === c.id || undefined}
            onDragOver={e => { if (onMove) { e.preventDefault(); setOver(c.id); } }}
            onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); }}
            onDrop={() => { clearPendingFocus(); const current = dragRef.current; dragRef.current = null; setDrag(null); setOver(null); if (current && current.fromColumn !== c.id && onMove) onMove(current.key, c.id); }}>
            <div className="mist-kb-h"><i style={{ background: c.color }} />{resolvedTitle}<span>{c.items.length}</span></div>
            {c.items.map(t => {
              const k = itemKey(t), movable = !!onMove && (canMove?.(t) ?? true);
              const showMoveControls = movable && columns.length > 1;
              const refKey = `${c.id}\0${k}`;
              const setCardRef = (el: HTMLElement | null) => {
                if (el) cardRefs.current.set(refKey, el);
                else cardRefs.current.delete(refKey);
              };
              const onDragStart = (e: React.DragEvent) => { if (!movable) { e.preventDefault(); return; } clearPendingFocus(); dragRef.current = { key: k, fromColumn: c.id }; setDrag(k); };
              const onDragEnd = () => { dragRef.current = null; setDrag(null); setOver(null); };
              const onKeyDown = showMoveControls ? (e: React.KeyboardEvent) => {
                if (e.target !== e.currentTarget || !e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
                if (e.key === 'ArrowLeft' && prevCol) { e.preventDefault(); schedulePendingFocus(k, prevCol.id); onMove!(k, prevCol.id); }
                else if (e.key === 'ArrowRight' && nextCol) { e.preventDefault(); schedulePendingFocus(k, nextCol.id); onMove!(k, nextCol.id); }
              } : undefined;
              const cardNode = onOpen ? (
                <button key={showMoveControls ? undefined : k} ref={setCardRef} type="button" className="mist-kb-card" draggable={movable} data-dragging={drag === k || undefined}
                  aria-keyshortcuts={showMoveControls ? 'Shift+ArrowLeft Shift+ArrowRight' : undefined}
                  onDragStart={onDragStart} onDragEnd={onDragEnd} onKeyDown={onKeyDown} onClick={() => onOpen(t)}>{renderCard(t)}</button>
              ) : (
                <div key={showMoveControls ? undefined : k} ref={setCardRef} className="mist-kb-card" draggable={movable} data-dragging={drag === k || undefined}
                  tabIndex={showMoveControls ? 0 : undefined}
                  aria-keyshortcuts={showMoveControls ? 'Shift+ArrowLeft Shift+ArrowRight' : undefined}
                  onDragStart={onDragStart} onDragEnd={onDragEnd} onKeyDown={onKeyDown}>{renderCard(t)}</div>
              );
              if (!showMoveControls) return cardNode;
              return (
                <div key={k} className="mist-kb-item" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {cardNode}
                  <div className="mist-kb-move" style={{ display: 'flex', justifyContent: 'flex-end', gap: 2 }}>
                    <IconButton icon={ChevronLeft} size="sm" label={prevCol ? `${uiText('移至')} ${colTitle(prevCol)}` : uiText('已在第一列')} preserveLabel disabled={!prevCol} onClick={() => prevCol && onMove!(k, prevCol.id)} />
                    <IconButton icon={ChevronRight} size="sm" label={nextCol ? `${uiText('移至')} ${colTitle(nextCol)}` : uiText('已在最后一列')} preserveLabel disabled={!nextCol} onClick={() => nextCol && onMove!(k, nextCol.id)} />
                  </div>
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}

/** 设置行：左侧标题+说明，右侧控件。 */
export function SettingRow({ title, preserveTitle = false, description, preserveDescription = false, control }: { title: React.ReactNode; preserveTitle?: boolean; description?: React.ReactNode; preserveDescription?: boolean; control: React.ReactNode }) {
  return <div className="mist-setting-row"><div><b>{preserveTitle ? title : uiText(title)}</b>{description && <small>{preserveDescription ? description : uiText(description)}</small>}</div>{control}</div>;
}

export { toneAttr };
