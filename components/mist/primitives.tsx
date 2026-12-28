import { uiText, ui } from '../../services/interfaceLanguage';
import React from 'react';
import { createPortal } from 'react-dom';
import type { LucideIcon } from 'lucide-react';
import { AlertTriangle, ChevronLeft, ChevronRight, Info, Loader2 } from 'lucide-react'; // mist-allow: Button 的 loading 态是唯一允许的 spinner
import { cx, toneAttr, type Size, type Tone } from './types';
import { AssistantEyes } from './AssistantEyes';
import { parseAvatarIdentity, parsePersonIdentity, parseInitialsIdentity, patternColorFromIdentity, defaultAvatarColor, AVATAR_COLORS } from '../../lib/avatarIdentity';
import { useAvatarPerson } from './avatarDirectory';

/* ───────────── 长文本 ───────────── */
/** 取 ReactNode 中的纯文本（用于截断时的 title 完整文本）。 */
export function plainText(node: React.ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(plainText).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) return plainText(node.props.children);
  return '';
}
/** 文字被省略号截断时，悬停补上 title 显示完整文本（data-full-text 提供原文）。 */
export function revealTruncatedTitle(e: React.PointerEvent<HTMLElement>) {
  const el = e.currentTarget, full = el.dataset.fullText;
  if (!full) return;
  if (el.title && el.dataset.autoTitle !== '1') return;
  const t = el.querySelector<HTMLElement>('.mist-btn-t') ?? el;
  if (t.scrollWidth > t.clientWidth + 1) {
    el.title = full;
    el.dataset.autoTitle = '1';
  } else if (el.dataset.autoTitle === '1') {
    el.removeAttribute('title');
    delete el.dataset.autoTitle;
  }
}

/* ───────────── Icon ───────────── */
export type IconProps = { icon: LucideIcon; size?: Exclude<Size, 'md'> | 'md'; className?: string; label?: string };
/** 统一图标：lucide 线性图标，描边 1.5。size: xs 13 / sm 15 / md 18(默认) / lg 22 */
export function Icon({ icon: I, size = 'md', className, label }: IconProps) {
  return <I className={cx('mist-icon', className)} data-size={size === 'md' ? undefined : size} aria-hidden={label ? undefined : true} aria-label={uiText(label)} />;
}

/* ───────────── Button ───────────── */
export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger' | 'ai' | 'white' | 'glass';
export type ButtonProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  variant?: ButtonVariant; size?: 'sm' | 'md' | 'lg';
  icon?: LucideIcon; iconRight?: LucideIcon; block?: boolean; loading?: boolean; children?: React.ReactNode;
};
/**
 * 按钮。一屏只放一个 primary。
 * secondary = 浅填充（旧称 ghost），quiet = 无底文字按钮，white/glass 仅用于 Hero 大卡上。
 */
/** 禁用按钮的即时浮动原因气泡：不受原生 title 延迟和父容器 overflow:hidden 裁切影响。 */
function DisabledTip({ tip, tipId, block, children }: { tip: string; tipId: string; block?: boolean; children: React.ReactNode }) {
  const wrapRef = React.useRef<HTMLSpanElement>(null);
  const lastPointerTypeRef = React.useRef<string>('');
  const lastTouchAtRef = React.useRef<number>(0);
  const openOnPointerDownRef = React.useRef(false);
  const [pos, setPos] = React.useState<{ left: number; top: number; placement: 'top' | 'bottom'; portal: Element } | null>(null);
  const show = () => {
    const el = wrapRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const half = Math.min(140, Math.max(16, window.innerWidth / 2 - 12));
    const left = Math.min(Math.max(rect.left + rect.width / 2, half), Math.max(half, window.innerWidth - half));
    const placement: 'top' | 'bottom' = rect.top < 56 ? 'bottom' : 'top';
    const top = placement === 'top' ? rect.top - 8 : rect.bottom + 8;
    setPos({ left, top, placement, portal: el.closest('.mist-root') || document.body });
  };
  const hide = () => setPos(null);
  React.useEffect(() => {
    if (!pos) return;
    const outside = (e: PointerEvent) => { if (!wrapRef.current?.contains(e.target as Node)) hide(); };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.key === 'Process') return;
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      hide();
    };
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [!!pos]);
  return (
    <span
      ref={wrapRef}
      className="mist-tip-wrap"
      data-block={block || undefined}
      tabIndex={0}
      aria-describedby={tipId}
      onPointerDown={e => {
        lastPointerTypeRef.current = e.pointerType;
        if (e.pointerType === 'touch') lastTouchAtRef.current = Date.now();
        openOnPointerDownRef.current = !!pos;
      }}
      onPointerEnter={e => { if (e.pointerType !== 'touch') { lastPointerTypeRef.current = e.pointerType; show(); } }}
      onPointerLeave={e => { if (e.pointerType !== 'touch') hide(); }}
      onMouseEnter={() => { if (Date.now() - lastTouchAtRef.current > 700) show(); }}
      onMouseLeave={() => { if (Date.now() - lastTouchAtRef.current > 700) hide(); }}
      onFocus={show}
      onBlur={hide}
      onClick={e => { e.stopPropagation(); if (lastPointerTypeRef.current === 'touch' && openOnPointerDownRef.current) hide(); else show(); }}
      onKeyDown={e => { if (e.nativeEvent.isComposing || e.keyCode === 229 || e.key === 'Process') return; if (e.key === 'Escape' && pos) { e.stopPropagation(); hide(); } }}
    >
      {children}
      <span id={tipId} className="mist-sr-only">{tip}</span>
      {pos && createPortal(
        <span role="tooltip" aria-hidden="true" className="mist-tip" data-placement={pos.placement} style={{ left: pos.left, top: pos.top }}>{tip}</span>,
        pos.portal,
      )}
    </span>
  );
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon, iconRight, block, loading, children, className, type = 'button', disabled, title, ...rest }, ref) {
  const tipId = React.useId();
  const tip = disabled && typeof title === 'string' ? uiText(title.trim()) : '';
  const describedBy = [rest['aria-describedby'], tip ? tipId : undefined].filter(Boolean).join(' ') || undefined;
  const button = (
    <button ref={ref} type={type} className={cx('mist-btn', className)} disabled={disabled || loading}
      title={tip || title}
      data-full-text={typeof children === 'string' ? uiText(children) : undefined} onPointerEnter={revealTruncatedTitle}
      data-variant={variant === 'secondary' ? undefined : variant} data-size={size === 'md' ? undefined : size}
      data-block={block || undefined} data-loading={loading || undefined} aria-busy={loading || undefined} {...rest}
      aria-describedby={describedBy}
      {...(rest.onPointerEnter ? { onPointerEnter: (e: React.PointerEvent<HTMLButtonElement>) => { revealTruncatedTitle(e); rest.onPointerEnter!(e); } } : null)}>
      {loading ? <Icon icon={Loader2} size="sm" className="mist-spin" /* mist-allow */ /> : icon ? <Icon icon={icon} size="sm" /> : null}
      {typeof children === 'string' || typeof children === 'number' ? <span className="mist-btn-t">{uiText(children)}</span> : children}
      {iconRight && <Icon icon={iconRight} size="sm" />}
    </button>
  );
  return tip ? <DisabledTip tip={tip} tipId={tipId} block={block}>{button}</DisabledTip> : button;
});

export type IconButtonProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { icon: LucideIcon; label: string; preserveLabel?: boolean; size?: 'sm' | 'md'; dot?: boolean; count?: number };
/** 纯图标按钮。label 必填（无障碍 + tooltip）。dot = 右上角红点（未读通知）；count > 0 时改为数字角标（待处理条数）。 */
export function IconButton({ icon, label, preserveLabel = false, size = 'md', dot, count, className, type = 'button', ...rest }: IconButtonProps) {
  const resolvedLabel = preserveLabel ? label : uiText(label);
  return (
    <button type={type} className={cx('mist-icon-btn', className)} aria-label={resolvedLabel} title={resolvedLabel} data-size={size === 'sm' ? 'sm' : undefined} {...rest}>
      <Icon icon={icon} size={size === 'sm' ? 'sm' : 'md'} />{count ? <span className="mist-pip-count" aria-hidden="true">{count > 99 ? '99+' : count}</span> : dot && <span className="mist-pip" />}
    </button>
  );
}

export function TextLink({ icon, iconRight, preserveLabel = false, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon?: LucideIcon; iconRight?: LucideIcon; preserveLabel?: boolean }) {
  return <button type="button" className="mist-link" {...rest}>{icon && <Icon icon={icon} size="xs" />}{preserveLabel ? children : uiText(children)}{iconRight && <Icon icon={iconRight} size="xs" />}</button>;
}

/* ───────────── Pill / Chip / Tile / Kbd ───────────── */
/** 状态标签（只读）。带圆点；plain 去掉圆点。tone 语义见 docs/03-components.md#状态色 */
export function Pill({ tone = 'neutral', plain, preserveLabel = false, children }: { tone?: Tone; plain?: boolean; preserveLabel?: boolean; children: React.ReactNode }) {
  const title = typeof children === 'string' ? (preserveLabel ? children : uiText(children)) : plainText(children) || undefined;
  return <span className="mist-pill" data-tone={toneAttr(tone)} data-plain={plain || undefined} title={title}><span className="mist-pill-t">{preserveLabel ? children : uiText(children)}</span></span>;
}
/** 筛选芯片（可点击，打开下拉）。label 灰，value 加粗。 */
export function Chip({ label, value, icon, iconRight, pressed, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: React.ReactNode; value?: React.ReactNode; icon?: LucideIcon; iconRight?: LucideIcon; pressed?: boolean }) {
  return <button type="button" className="mist-chip" aria-pressed={pressed} {...rest}>{icon && <Icon icon={icon} size="sm" />}{uiText(label)}{value != null && <b>{value}</b>}{iconRight && <Icon icon={iconRight} size="xs" />}</button>;
}
/** 图标底块（统计卡、关联列表、空状态用） */
export function Tile({ icon, tone, size, children }: { icon?: LucideIcon; tone?: Tone; size?: 'sm' | 'md'; children?: React.ReactNode }) {
  return <span className="mist-tile" data-tone={toneAttr(tone)} data-size={size === 'sm' ? 'sm' : undefined}>{icon ? <Icon icon={icon} size="sm" /> : children}</span>;
}
/** AI 紫藤色徽标 */
export function AIBadge({ icon = AssistantEyes, size }: { icon?: LucideIcon; size?: 'md' | 'lg' }) {
  return <span className="mist-badge" data-size={size === 'lg' ? 'lg' : undefined}><Icon icon={icon} size="sm" /></span>;
}
export const Kbd = ({ children }: { children: React.ReactNode }) => <kbd className="mist-kbd">{uiText(children)}</kbd>;

/* ───────────── Segmented / Tabs ───────────── */
export type Option<V extends string> = { value: V; label?: React.ReactNode; icon?: LucideIcon; ariaLabel?: string; ariaControls?: string; count?: number; guideKey?: string; guideLabel?: string };
/** 分段器：2–4 个互斥视图（今天/本周、列表/看板）。 */
export function Segmented<V extends string>({ options, value, onChange, ariaLabel, disabled }: { options: Option<V>[]; value: V; onChange: (v: V) => void; ariaLabel?: string; disabled?: boolean }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [scrollFade, setScrollFade] = React.useState(false);
  const optionKey = JSON.stringify(options.map(o => [o.value, typeof o.label === 'string' ? uiText(o.label) : plainText(o.label), Boolean(o.icon)]));

  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let cancelled = false;
    const sync = () => {
      if (cancelled) return;
      const next = el.scrollWidth > el.clientWidth + 1 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setScrollFade(prev => (prev === next ? prev : next));
    };
    sync();
    el.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(sync) : null;
    if (observer) {
      observer.observe(el);
      for (const child of Array.from(el.children)) observer.observe(child);
    }
    const fontsReady = document.fonts?.ready;
    if (fontsReady && typeof fontsReady.then === 'function') {
      void fontsReady.then(sync, () => {});
    }
    return () => {
      cancelled = true;
      el.removeEventListener('scroll', sync);
      window.removeEventListener('resize', sync);
      observer?.disconnect();
    };
  }, [optionKey, options.length, value]);

  return (
    <div ref={ref} className="mist-seg" role="group" aria-label={uiText(ariaLabel)} data-mist-scroll="x" data-scroll-fade={scrollFade ? 'true' : undefined}>
      {options.map(o => (
        <button key={o.value} type="button" disabled={disabled} aria-pressed={o.value === value} aria-label={uiText(o.ariaLabel)}
          data-ai-guide={o.guideKey} data-ai-guide-label={o.guideLabel} onClick={() => { if (!disabled) onChange(o.value); }}>
          {o.icon && <Icon icon={o.icon} size="sm" />}{uiText(o.label)}
        </button>
      ))}
    </div>
  );
}
/** 横向标签键盘：tablist 的直接子按钮复用，左右键/Home/End 只移动焦点，原生按钮确认切换。 */
export function useTabNavigation<V extends string>(values: readonly V[], value: V) {
  const [focusValue, setFocusValue] = React.useState(value);
  const entry = values.includes(value) ? value : values[0];
  const stop = values.includes(focusValue) ? focusValue : entry;
  React.useEffect(() => setFocusValue(value), [value]);
  const listProps = { onBlur: (event: React.FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget) && entry !== undefined) setFocusValue(entry);
  } };
  // Focus navigation must not trigger data fetching, domain resets or other business-page callbacks.
  const tabProps = (tabValue: V) => ({
    tabIndex: tabValue === stop ? 0 : -1,
    onFocus: () => setFocusValue(tabValue),
    onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const index = values.indexOf(tabValue);
      const next = event.key === 'ArrowRight' ? (index + 1) % values.length
        : event.key === 'ArrowLeft' ? (index + values.length - 1) % values.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? values.length - 1 : -1;
      if (index < 0 || next < 0) return;
      event.preventDefault();
      const tabs = Array.from(event.currentTarget.parentElement?.children ?? [])
        .filter((element): element is HTMLButtonElement => element instanceof HTMLButtonElement && element.getAttribute('role') === 'tab');
      tabs[next]?.focus();
    },
  });
  return { listProps, tabProps };
}
/** 页面级标签：左右键/Home/End 移动焦点，Enter/Space 或点击切换；Tab 进出只停一项。 */
export function Tabs<V extends string>({ options, value, onChange, ariaLabel }: { options: Option<V>[]; value: V; onChange: (v: V) => void; ariaLabel?: string }) {
  const keyboard = useTabNavigation(options.map(option => option.value), value);
  const activeRef = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    const reveal = () => {
      const el = activeRef.current;
      const list = el?.parentElement;
      if (!el || !list || list.scrollWidth <= list.clientWidth) return;
      const item = el.getBoundingClientRect();
      const box = list.getBoundingClientRect();
      let nextScrollLeft = list.scrollLeft;
      if (item.left < box.left) nextScrollLeft += item.left - box.left;
      else if (item.right > box.right) nextScrollLeft += item.right - box.right;
      else return;
      list.scrollLeft = Math.max(0, Math.min(list.scrollWidth - list.clientWidth, nextScrollLeft));
    };
    reveal();
    window.addEventListener('resize', reveal);
    return () => window.removeEventListener('resize', reveal);
  }, [value, options.length]);
  return (
    <div className="mist-tabs" role="tablist" aria-label={ariaLabel ? uiText(ariaLabel) : undefined} data-mist-scroll="x" {...keyboard.listProps}>
      {options.map(o => (
        <button key={o.value} ref={o.value === value ? activeRef : undefined} type="button" role="tab" aria-selected={o.value === value}
          aria-controls={o.ariaControls}
          data-ai-guide={o.guideKey} data-ai-guide-label={o.guideLabel}
          {...keyboard.tabProps(o.value)} onClick={() => onChange(o.value)}>
          {o.icon && <Icon icon={o.icon} size="sm" />}{uiText(o.label)}{o.count != null && <span className="mist-tab-count">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/* ───────────── Avatar ───────────── */
const presetAvatarCache = new Map<string, string>();
/** 预设头像（dicebear:v1:…）按需加载生成器，转为可直接显示的 SVG 地址；普通图片地址原样返回。 */
export function useAvatarSource(src?: string | null, onError?: () => void): string | undefined {
  const identity = src ? parseAvatarIdentity(src) : null;
  const person = parsePersonIdentity(src);
  const [resolved, setResolved] = React.useState<{ src: string; url: string } | null>(null);
  React.useEffect(() => {
    if (!src || (!identity && !person) || presetAvatarCache.has(src)) return;
    let live = true;
    const generation = person ? import('../../lib/avatarPerson').then(({generatePersonAvatar}) => generatePersonAvatar(person)) : import('../../lib/avatarPresets').then(({generateAvatar}) => generateAvatar(identity!.family,identity!.seed,identity!.animated));
    generation.then(url => {
      presetAvatarCache.set(src, url);
      if (presetAvatarCache.size > 64) presetAvatarCache.delete(presetAvatarCache.keys().next().value!);
      if (live) setResolved({ src, url });
    }).catch(() => { if (live) onError?.(); });
    return () => { live = false; };
  }, [src]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!src || parseInitialsIdentity(src)) return undefined;
  if (!identity && !person) return /^(person|initials):/.test(src) ? undefined : src;
  return presetAvatarCache.get(src) ?? (resolved?.src === src ? resolved.url : undefined);
}
export function avatarInitials(name: string): string {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed) return '';
  if (trimmed.startsWith('+')) return trimmed;
  if (/^[A-Za-z0-9]/.test(trimmed)) {
    const words = trimmed.split(/[\s._-]+/).filter(Boolean);
    return words.slice(0, 2).map(w => w[0]).join('').toUpperCase();
  }
  return Array.from(trimmed)[0] || '';
}
export function Avatar({ name, preserveAlt = true, src, tone, size, identityKey }: { name: string; preserveAlt?: boolean; src?: string | null; tone?: Tone; size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl'; identityKey?: string }) {
  const safeName = typeof name === 'string' ? name : '';
  const person = useAvatarPerson(safeName, identityKey);
  const source = src === undefined ? person?.src : src;
  const [failedSrc,setFailedSrc]=React.useState<string>();
  const shown = useAvatarSource(source);
  const counter = safeName.startsWith('+');
  const hasTone = Boolean(toneAttr(tone));
  const color = AVATAR_COLORS.find(color => color.id === (parseInitialsIdentity(source) ?? patternColorFromIdentity(source) ?? defaultAvatarColor(person?.id ?? identityKey ?? safeName)))!;
  return (
    <span className="mist-avatar" data-tone={toneAttr(tone)} data-counter={counter || undefined} data-size={size && size !== 'md' ? size : undefined} title={preserveAlt ? safeName : uiText(safeName)} style={counter || hasTone ? undefined : {backgroundColor:color.value,color:color.ink}}>
      {shown && failedSrc!==shown ? <img onError={()=>setFailedSrc(shown)} src={shown} alt="" /> : counter ? safeName : avatarInitials(safeName)}
    </span>
  );
}
/** overlap：小组头像沿用个人配色，主题框色分隔重叠边缘。 */
export function AvatarStack({ people, size = 'sm', max = 4, overlap = false }: { people: Array<{ name: string; tone?: Tone; src?: string; identityKey?: string }>; size?: 'xs' | 'sm'; max?: number; overlap?: boolean }) {
  const visibleCount = people.length === max + 1 ? people.length : max;
  const shown = people.slice(0, visibleCount);
  return <span className="mist-stack" data-overlap={overlap || undefined}>{shown.map((p, i) => <Avatar key={p.identityKey ?? i} {...p} size={size} />)}{people.length > visibleCount && <Avatar name={`+${people.length - visibleCount}`} size={size} />}</span>;
}

/* ───────────── Card ───────────── */
export type CardProps = React.HTMLAttributes<HTMLElement> & { as?: 'article' | 'section' | 'div' | 'aside' | 'nav'; tone?: 'ai' | 'accent'; clip?: boolean; interactive?: boolean };
/** 卡片：纯白/深底面，无描边无阴影。interactive = 整卡可点（悬停变 card-2）。 */
export function Card({ as = 'article', tone, clip, interactive, className, children, ...rest }: CardProps) {
  const Tag = as as 'article';
  return <Tag className={cx('mist-card', className)} data-tone={tone} data-clip={clip || undefined} data-interactive={interactive || undefined} {...rest}>{uiText(children)}</Tag>;
}
/** 卡片按钮版（统计卡等整卡可点击的场景） */
export function CardButton({ className, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={cx('mist-card', className)} data-interactive {...rest}>{uiText(children)}</button>;
}
export function CardHeader({ title, sub, preserveTitle = false, preserveSub = false, leading, tools, children }: { title: React.ReactNode; sub?: React.ReactNode; preserveTitle?: boolean; preserveSub?: boolean; leading?: React.ReactNode; tools?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="mist-card-h">
      {leading}
      <div style={{ minWidth: 0 }}><div className="mist-h2">{preserveTitle ? title : uiText(title)}</div>{sub && <small className="mist-card-sub">{preserveSub ? sub : uiText(sub)}</small>}</div>
      {uiText(children)}
      {tools && <div className="mist-card-tools">{tools}</div>}
    </div>
  );
}
export const CardBody = ({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) => <div className="mist-card-body" style={style}>{uiText(children)}</div>;
export const CardFooter = ({ children }: { children: React.ReactNode }) => <div className="mist-card-foot">{uiText(children)}</div>;

/* ───────────── Progress ───────────── */
/** 阶段进度条：total 段，current 为当前阶段（0 起）。 */
export function StageProgress({ total, current, label }: { total: number; current: number; label?: string }) {
  return <div className="mist-prog" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={current} aria-label={uiText(label)}>
    {Array.from({ length: total }, (_, i) => <i key={i} data-s={i < current ? 'done' : i === current ? 'now' : undefined} />)}
  </div>;
}
/** 水平计量条，可叠加多段（例如 已QC + 生产中）。 */
export function Meter({ segments, caption }: { segments: Array<{ value: number; tone?: Tone }>; caption?: React.ReactNode }) {
  return <div className="mist-meter"><div className="mist-meter-track">{segments.map((s, i) => <i key={i} style={{ width: `${Math.max(0, Math.min(100, s.value))}%` }} data-tone={toneAttr(s.tone)} />)}</div>{caption && <span>{uiText(caption)}</span>}</div>;
}

/* ───────────── KeyValue / Facts ───────────── */
export function KeyValue({ items }: { items: Array<{ label: React.ReactNode; value: React.ReactNode; mono?: boolean; stacked?: boolean; preserveLabel?: boolean }> }) {
  return <dl className="mist-kv">{items.map((it, i) => <div key={i} className={it.stacked ? 'mist-kv-stacked' : undefined}><dt>{it.preserveLabel ? it.label : uiText(it.label)}</dt><dd className={it.mono ? 'mist-mono' : undefined}>{it.value}</dd></div>)}</dl>;
}
export function Facts({ items, cols = 2 }: { items: Array<{ label: React.ReactNode; value: React.ReactNode }>; cols?: 2 | 3 | 4 }) {
  return <div className="mist-facts" data-cols={cols === 2 ? undefined : cols}>{items.map((it, i) => <div key={i}><small>{uiText(it.label)}</small><b>{it.value}</b></div>)}</div>;
}

/* ───────────── Object (缩略图 + 名称 + 编号) ───────────── */
export function Thumb({ src, icon, size, alt = '', preserveAlt = false }: { src?: string; icon?: LucideIcon; size?: 'sm' | 'md' | 'lg'; alt?: string; preserveAlt?: boolean }) {
  return <span className="mist-thumb" data-size={size && size !== 'md' ? size : undefined}>{src ? <img src={src} alt={preserveAlt ? alt : uiText(alt)} /> : icon ? <Icon icon={icon} /> : null}</span>;
}
export function ObjectCell({ thumb, name, meta }: { thumb?: React.ReactNode; name: React.ReactNode; meta?: React.ReactNode }) {
  const nameTitle = plainText(name).trim() || undefined;
  const metaTitle = meta != null ? plainText(meta).trim() || undefined : undefined;
  return (
    <div className="mist-obj">
      {thumb}
      <div>
        <div className="mist-obj-name" title={nameTitle}>{name}</div>
        {meta && <div className="mist-obj-meta" title={metaTitle}>{meta}</div>}
      </div>
    </div>
  );
}
export const Mono = ({ children, preserve = true, className, style }: { children: React.ReactNode; preserve?: boolean; className?: string; style?: React.CSSProperties }) => <span className={cx('mist-mono', className)} style={style}>{preserve ? children : uiText(children)}</span>;

/* ───────────── Empty / Skeleton / Banner ───────────── */
export function EmptyState({ icon, title, preserveTitle = false, description, preserveDescription = false, action, compact }: { icon?: LucideIcon; title: React.ReactNode; preserveTitle?: boolean; description?: React.ReactNode; preserveDescription?: boolean; action?: React.ReactNode; compact?: boolean }) {
  return <div className="mist-empty" data-compact={compact || undefined}>{icon && <Tile icon={icon} />}<b>{preserveTitle ? title : uiText(title)}</b>{description && <span>{preserveDescription ? description : uiText(description)}</span>}{action}</div>;
}
export function Skeleton({ width = '100%', height = 12, radius }: { width?: number | string; height?: number; radius?: number }) {
  return <span className="mist-skel" style={{ width, height, borderRadius: radius }} aria-hidden />;
}
/**
 * 页面内提示，不是弹窗。variant：
 * - inline（默认）：原有色块，用于弹窗内与 AI 建议。
 * - status：对象的当前状态说明，一行色点 + 短文字，放在标题下方，不染整块背景。
 * - notice：动手前必须看清的阻断或风险，白底、左侧细色条，保留在原位。
 */
export type BannerVariant = 'inline' | 'status' | 'notice';
export function Banner({ tone = 'accent', icon, title, preserveTitle = false, children, preserveText = false, actions, variant: requested, live, 'data-voice-banner': voiceBanner }: { tone?: Tone; icon?: LucideIcon; title: React.ReactNode; preserveTitle?: boolean; children?: React.ReactNode; preserveText?: boolean; actions?: React.ReactNode; variant?: BannerVariant; live?: boolean; 'data-voice-banner'?: 'true' }) {
  // Unmarked banners read as notices; AI suggestions keep their own surface; 'inline' stays for the shell's floating card.
  const variant = requested ?? (tone === 'ai' ? 'inline' : 'notice');
  const role = live === true
    ? (tone === 'bad' ? 'alert' : 'status')
    : live === false
      ? 'note'
      : tone === 'bad'
        ? 'alert'
        : 'note';
  const renderedTitle = preserveTitle ? title : uiText(title);
  const renderedChildren = preserveText ? children : uiText(children);
  if (variant === 'status') return <div className="mist-status-line" data-tone={toneAttr(tone)} data-voice-banner={voiceBanner} role={role}><span className="mist-status-dot" aria-hidden="true" /><b>{renderedTitle}</b>{children && <span className="mist-status-text">{renderedChildren}</span>}{actions && <span className="mist-status-act">{actions}</span>}</div>;
  // Notices always lead with an icon so every blocker reads the same: a warning triangle for warn/bad, info otherwise.
  const lead = icon ?? (variant === 'notice' ? (tone === 'warn' || tone === 'bad' ? AlertTriangle : Info) : undefined);
  return <div className="mist-banner" data-variant={variant === 'notice' ? 'notice' : undefined} data-tone={toneAttr(tone)} data-voice-banner={voiceBanner} role={role}>{lead && <Icon icon={lead} />}<div><b>{renderedTitle}</b>{children && <p>{renderedChildren}</p>}</div>{actions && <div className="mist-banner-act">{actions}</div>}</div>;
}

/* ───────────── Pagination ───────────── */
export function Pagination({ page, pages, onChange }: { page: number; pages: number; onChange: (p: number) => void }) {
  return <span className="mist-tfoot-pg">
    <IconButton icon={ChevronLeft} label="上一页" size="sm" disabled={page <= 1} onClick={() => onChange(page - 1)} />
    <span className="mist-num">{page} / {pages}</span>
    <IconButton icon={ChevronRight} label="下一页" size="sm" disabled={page >= pages} onClick={() => onChange(page + 1)} />
  </span>;
}
