import { uiText, ui } from '../../services/interfaceLanguage';
import React from 'react';
import { createPortal } from 'react-dom';
import type { LucideIcon } from 'lucide-react';
import { AlertCircle, ChevronDown, CircleCheck, Search, X } from 'lucide-react';
import { useMistPortalTarget } from './shell';
import { EmptyState, Icon, IconButton, Kbd, Tile } from './primitives';
import { installUiSoundActivation, playFeedbackSound } from '../../services/uiSoundService';

/** True inside a Dialog or Drawer: page-level feedback there must stay in the overlay, not go to the shell behind the scrim. */
export const InModalContext = React.createContext(false);
export const useInModal = () => React.useContext(InModalContext);

const ModalAncestors = React.createContext<readonly string[]>([]);
const modalStack: HTMLElement[] = [];
const modalAncestors = new WeakMap<HTMLElement,readonly string[]>();
const focusableSelector = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]';

function focusableIn(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(focusableSelector)).filter(el => {
    if (el.tabIndex < 0 || el.closest('[hidden], [inert]')) return false;
    for (let parent: HTMLElement | null = el; parent && parent !== container.parentElement; parent = parent.parentElement) {
      const style = window.getComputedStyle(parent);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
    return true;
  }).sort((a, b) => a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
}

function ownedMenu(node: HTMLElement, target: Node | null) {
  const controlled = target instanceof HTMLElement && node.contains(target) && target.getAttribute('aria-expanded') === 'true' ? document.getElementById(target.getAttribute('aria-controls') ?? '') : null;
  if (controlled?.dataset.mistOwner === node.id) return controlled;
  return Array.from(document.querySelectorAll<HTMLElement>('[data-mist-owner]'))
    .find(menu => menu.dataset.mistOwner === node.id && !!target && menu.contains(target));
}

function setModalCovered(node: HTMLElement, covered: boolean) {
  node.toggleAttribute('inert', covered);
  const scrim = node.previousElementSibling;
  if (scrim?.classList.contains('mist-scrim')) scrim.toggleAttribute('inert', covered);
  if (!node.id) return;
  for (const menu of document.querySelectorAll<HTMLElement>('[data-mist-owner]')) {
    if (menu.dataset.mistOwner === node.id) menu.toggleAttribute('inert', covered);
  }
}

/** 顶层浮层独占交互，关闭后回到触发器；允许自身的 portal 菜单。 */
export function useModalFocus(open: boolean, onClose: () => void, ref: React.RefObject<HTMLElement | null>) {
  const target = useMistPortalTarget();
  const ancestors=React.useContext(ModalAncestors);
  const cb = React.useRef(onClose);
  cb.current = onClose;
  React.useLayoutEffect(() => {
    const node = ref.current;
    if (!open || !node) return;
    const prev = document.activeElement as HTMLElement | null;
    modalAncestors.set(node,ancestors);
    // Reconnecting layout effects can register a portal child before its
    // owner. Keep the child above its owner regardless of that order.
    const childIndex=modalStack.findIndex(modal=>modalAncestors.get(modal)?.includes(node.id));
    if(childIndex>=0){
      modalStack.splice(childIndex,0,node);
      setModalCovered(node,true);
    }else{
      const previousTop=modalStack.at(-1);
      if(previousTop)setModalCovered(previousTop,true);
      modalStack.push(node);
    }
    const isTop = () => modalStack.at(-1) === node;
    const focusFirst = () => (focusableIn(node)[0] ?? node).focus();
    const h = (e: KeyboardEvent) => {
      if (!isTop() || ownedMenu(node, e.target as Node)) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); cb.current(); return; }
      if (e.key !== 'Tab') return;
      const items = focusableIn(node), first = items[0], last = items.at(-1);
      if (!first || (e.shiftKey && document.activeElement === first) || (!e.shiftKey && document.activeElement === last) || !node.contains(document.activeElement)) {
        e.preventDefault(); (e.shiftKey ? last : first)?.focus();
        if (!first) node.focus();
      }
    };
    const onFocus = (e: FocusEvent) => { if (isTop() && !node.contains(e.target as Node) && !ownedMenu(node, e.target as Node)) focusFirst(); };
    document.addEventListener('keydown', h, true);
    document.addEventListener('focusin', onFocus);
    if (isTop()) {
      const initial = focusableIn(node).find(element => element.hasAttribute('data-mist-initial-focus'));
      if (initial) initial.focus();
      else focusFirst();
    }
    return () => {
      document.removeEventListener('keydown', h, true);
      document.removeEventListener('focusin', onFocus);
      const wasTop = isTop();
      const i = modalStack.indexOf(node); if (i >= 0) modalStack.splice(i, 1);
      modalAncestors.delete(node);
      setModalCovered(node, false);
      if (!wasTop) return;
      const nextTop = modalStack.at(-1);
      if (nextTop) setModalCovered(nextTop, false);
      if (prev?.isConnected) prev.focus();
      // React's close commit may subsequently restore its old BODY selection.
      // Retry only while focus is unclaimed; never override a new page or modal.
      queueMicrotask(() => {
        const top = modalStack.at(-1);
        if (document.activeElement === document.body && prev?.isConnected && (!top || top.contains(prev))) prev.focus();
      });
    };
  }, [open, ref, target, ancestors]);
}

function ModalContent({id,children}:{id:string;children:React.ReactNode}){
  const ancestors=React.useContext(ModalAncestors);
  const descendants=React.useMemo(()=>[...ancestors,id],[ancestors,id]);
  return <ModalAncestors.Provider value={descendants}><InModalContext.Provider value={true}>{children}</InModalContext.Provider></ModalAncestors.Provider>;
}
/** 浮层统一挂到 .mist-root 内（保证 token 生效），没有则挂 body。 */
export function Portal({ children }: { children: React.ReactNode }) {
  const target = useMistPortalTarget();
  return createPortal(children, target ?? document.body);
}

/* ───────────── Dialog ───────────── */
export type DialogProps = { open: boolean; onClose: () => void; title: React.ReactNode; description?: React.ReactNode; icon?: LucideIcon; tone?: 'accent' | 'bad' | 'warn' | 'ok'; children?: React.ReactNode; footer?: React.ReactNode; width?: number };
/** 居中弹窗：只用于需要打断的确认（删除、提交不可撤回操作）。普通编辑用 Drawer 或页内表单。 */
export function Dialog({ open, onClose, title, description, icon, tone = 'accent', children, footer, width }: DialogProps) {
  const nested = useInModal();
  const ref = React.useRef<HTMLDivElement>(null);
  const id = React.useId();
  useModalFocus(open, onClose, ref);
  if (!open) return null;
  return <Portal><div className="mist-scrim" onClick={onClose} />
    <div ref={ref} id={id} tabIndex={-1} className="mist-dialog" data-nested={nested || undefined} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={description ? `${id}-description` : undefined} style={width ? { width: `min(${width}px, 92vw)` } : undefined}>
      <div className="mist-dialog-h">{icon && <Tile icon={icon} tone={tone} />}<div style={{ flex: 1 }}><div id={`${id}-title`} className="mist-h2">{uiText(title)}</div>{description && <p id={`${id}-description`}>{uiText(description)}</p>}</div><IconButton icon={X} label={uiText("关闭")} size="sm" onClick={onClose} /></div>
      {children && <div className="mist-dialog-body"><ModalContent id={id}>{uiText(children)}</ModalContent></div>}
      {footer && <div className="mist-dialog-foot">{footer}</div>}
    </div></Portal>;
}

/* ───────────── Drawer ───────────── */
export type DrawerProps = { open: boolean; onClose: () => void; title: React.ReactNode; sub?: React.ReactNode; leading?: React.ReactNode; tone?: 'ai'; size?: 'md' | 'lg'; children: React.ReactNode; footer?: React.ReactNode; bodyless?: boolean };
/** 右侧抽屉：快速查看/编辑记录、AI 助手。不离开当前列表。 */
export function Drawer({ open, onClose, title, sub, leading, tone, size, children, footer, bodyless }: DrawerProps) {
  const nested = useInModal();
  const ref = React.useRef<HTMLElement>(null);
  const id = React.useId();
  useModalFocus(open, onClose, ref);
  if (!open) return null;
  return <Portal><div className="mist-scrim" onClick={onClose} />
    <aside ref={ref} id={id} tabIndex={-1} className="mist-drawer" data-nested={nested || undefined} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={sub ? `${id}-description` : undefined} data-size={size === 'lg' ? 'lg' : undefined}>
      <div className="mist-drawer-h" data-tone={tone}>{leading}<div><b id={`${id}-title`}>{uiText(title)}</b>{sub && <small id={`${id}-description`}>{uiText(sub)}</small>}</div><IconButton icon={X} label={uiText("关闭")} onClick={onClose} /></div>
      <ModalContent id={id}>{bodyless ? children : <div className="mist-drawer-body">{uiText(children)}</div>}
      {footer && <div className="mist-drawer-foot">{footer}</div>}</ModalContent>
    </aside></Portal>;
}

/* ───────────── Command Palette ───────────── */
export type CommandItem = { id: string; group: string; label: string; hint?: string; hintMono?: boolean; icon?: LucideIcon; image?: string; keywords?: string; run: () => void };
/** ⌘K 命令面板：搜索跳转 + 操作。↑↓ 选择，↵ 执行，Esc 关闭。 */
export function CommandPalette({ open, onClose, items, query, onQueryChange, placeholder = '搜索开发案、订单、客户，或输入命令…' }: { open: boolean; onClose: () => void; items: CommandItem[]; query?: string; onQueryChange?: (query: string) => void; placeholder?: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const id = React.useId();
  const [internalQuery, setInternalQuery] = React.useState('');
  const queryChanged = React.useRef(onQueryChange); queryChanged.current = onQueryChange;
  const q = query ?? internalQuery;
  const setQ = (next: string) => { setInternalQuery(next); queryChanged.current?.(next); };
  const [active, setActive] = React.useState(0);
  useModalFocus(open, onClose, ref);
  React.useEffect(() => { if (open) { setQ(''); setActive(0); } }, [open]);
  const filtered = React.useMemo(() => { const s = q.trim().toLowerCase(); return items.filter(x => !s || `${x.label} ${uiText(x.label)} ${x.hint ?? ''} ${uiText(x.hint ?? '')} ${x.keywords ?? ''}`.toLowerCase().includes(s)); }, [q, items]);
  const groups = [...new Set(filtered.map(x => x.group))];
  const flat = groups.flatMap(g => filtered.filter(x => x.group === g).slice(0, 6));
  if (!open) return null;
  const exec = (it?: CommandItem) => { if (!it) return; onClose(); it.run(); };
  return <Portal><div className="mist-scrim" onClick={onClose} />
    <div ref={ref} id={id} tabIndex={-1} className="mist-palette" role="dialog" aria-modal="true" aria-label={uiText("搜索")}>
      <div className="mist-palette-q"><Icon icon={Search} /><input value={q} placeholder={uiText(placeholder)} aria-label={uiText(placeholder)}
        onChange={e => { setQ(e.target.value); setActive(0); }}
        onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(flat.length - 1, a + 1)); } else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(0, a - 1)); } else if (e.key === 'Enter') exec(flat[active]); }} /><Kbd>ESC</Kbd></div>
      <div className="mist-palette-list">
        {flat.length ? groups.map(g => <div key={g} className="mist-palette-grp"><small>{g}</small>
          {filtered.filter(x => x.group === g).slice(0, 6).map(it => { const idx = flat.indexOf(it); return (
            <button key={it.id} type="button" className="mist-palette-it" data-active={idx === active || undefined} onMouseEnter={() => setActive(idx)} onClick={() => exec(it)}>
              <span className="mist-tile">{it.image ? <img src={it.image} alt="" /> : it.icon && <Icon icon={it.icon} size="sm" />}</span>{uiText(it.label)}{it.hint && <small className={it.hintMono ? 'mist-mono' : undefined}>{uiText(it.hint)}</small>}
            </button>); })}
        </div>) : <EmptyState icon={Search} title={ui`没有找到「${q}」`} description={uiText("换个关键词，或输入编号试试")} compact />}
      </div>
      <div className="mist-palette-ft"><span>{uiText("↑↓ 选择")}</span><span>{uiText("↵ 打开")}</span><span>{uiText("⌘K 随时唤起")}</span></div>
    </div></Portal>;
}

/* ───────────── Dropdown (Chip + Menu) ───────────── */
/** 筛选下拉：portal 菜单；方向键/Home/End 导航，Esc 回到触发器，Tab 接续下一控件。 */
export function Dropdown<V extends string>({ label, value, options, onChange }: { label: React.ReactNode; value: V; options: Array<{ value: V; label: string }>; onChange: (v: V) => void }) {
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const [position, setPosition] = React.useState<React.CSSProperties>({ left: 0, top: 0 });
  const trigger = React.useRef<HTMLButtonElement>(null);
  const menu = React.useRef<HTMLDivElement>(null);
  const target = useMistPortalTarget();
  const id = React.useId();
  const close = (restoreFocus = true) => { setOpen(false); if (restoreFocus) trigger.current?.focus(); };
  const show = () => { setActive(Math.max(0, options.findIndex(o => o.value === value))); setOpen(true); };
  const moveTo = (index: number) => { setActive(index); menu.current?.querySelectorAll<HTMLButtonElement>('button')[index]?.focus(); };
  React.useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = trigger.current?.getBoundingClientRect();
      if (!anchor) return;
      const width = Math.min(Math.max(200, anchor.width), Math.max(0, window.innerWidth - 16));
      const height = menu.current?.getBoundingClientRect().height ?? 0;
      const below = anchor.bottom + 6;
      setPosition({ left: Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8)), top: below + height <= window.innerHeight - 8 ? below : Math.max(8, anchor.top - height - 6), minWidth: width, maxWidth: 'calc(100vw - 16px)', maxHeight: 'calc(100vh - 16px)', overflowY: 'auto' });
    };
    place();
    window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    menu.current?.querySelectorAll<HTMLButtonElement>('button')[active]?.focus();
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open, target]);
  React.useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (!trigger.current?.contains(e.target as Node) && !menu.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  const current = options.find(o => o.value === value);
  return (
    <div className="mist-menu-wrap">
      <button ref={trigger} id={`${id}-trigger`} type="button" className="mist-chip" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => open ? close() : show()} onKeyDown={e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); show(); } }}>{uiText(label)}<b>{uiText(current?.label)}</b><Icon icon={ChevronDown} size="xs" /></button>
      {open && <Portal><div ref={menu} id={id} className="mist-menu" role="menu" aria-labelledby={`${id}-trigger`} style={position}
        data-mist-owner={trigger.current?.closest('[role="dialog"]')?.id || undefined}
        onKeyDown={e => {
          if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
            e.preventDefault();
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? options.length - 1 : (active + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
            if (options.length) moveTo(next);
          } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
          else if (e.key === 'Tab') {
            const modal = trigger.current?.closest<HTMLElement>('[role="dialog"]');
            const scope = modal ?? document.body;
            const items = focusableIn(scope).filter(el => !menu.current?.contains(el));
            const index = trigger.current ? items.indexOf(trigger.current) : -1;
            const next = items[index + (e.shiftKey ? -1 : 1)] ?? (modal ? e.shiftKey ? items.at(-1) : items[0] : undefined);
            if (next) { e.preventDefault(); close(false); next.focus(); }
            else { close(); }
          }
        }}>
        {options.map((o, index) => <button key={o.value} type="button" role="menuitemradio" tabIndex={index === active ? 0 : -1} aria-checked={o.value === value}
          onFocus={() => setActive(index)} onClick={() => { onChange(o.value); close(); }}>{uiText(o.label)}</button>)}
      </div></Portal>}
    </div>
  );
}

/* ───────────── ActionMenu (IconButton + Menu) ───────────── */
/** 行内“更多”菜单：图标按钮触发，portal 菜单；方向键导航，Esc 关闭并回到触发器。 */
export type ActionMenuItem = { label: string; icon?: LucideIcon; tone?: 'bad'; onSelect: () => void };
export function ActionMenu({ label, icon, items, className, size = 'sm' }: { label: string; icon: LucideIcon; items: ActionMenuItem[]; className?: string; size?: 'sm' | 'md' }) {
  const [open, setOpen] = React.useState(false), [active, setActive] = React.useState(0);
  const [position, setPosition] = React.useState<React.CSSProperties>({ left: 0, top: 0 });
  const wrap = React.useRef<HTMLSpanElement>(null), menu = React.useRef<HTMLDivElement>(null), target = useMistPortalTarget();
  // 鼠标打开时焦点放在菜单本身，不给第一项画键盘焦点框；键盘打开仍直接落到第一项。
  const byPointer = React.useRef(false);
  const trigger = () => wrap.current?.querySelector('button') ?? null;
  const close = (restore = true) => { setOpen(false); if (restore) trigger()?.focus(); };
  React.useLayoutEffect(() => {
    if (!open) return;
    const place = () => { const a = trigger()?.getBoundingClientRect(); if (!a) return; const h = menu.current?.getBoundingClientRect().height ?? 0, w = menu.current?.getBoundingClientRect().width ?? 200; setPosition({ left: Math.max(8, Math.min(a.right - w, window.innerWidth - w - 8)), top: a.bottom + 6 + h <= window.innerHeight - 8 ? a.bottom + 6 : Math.max(8, a.top - h - 6) }); };
    place();
    if (byPointer.current) { menu.current?.focus(); setActive(-1); } else { menu.current?.querySelectorAll<HTMLButtonElement>('button')[0]?.focus(); setActive(0); }
    window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open, target]);
  React.useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node) && !menu.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h);
  }, [open]);
  const move = (i: number) => { setActive(i); menu.current?.querySelectorAll<HTMLButtonElement>('button')[i]?.focus(); };
  return <span ref={wrap} className={'mist-menu-wrap' + (className ? ' ' + className : '')} data-open={open || undefined}>
    <IconButton size={size} icon={icon} label={label} aria-haspopup="menu" aria-expanded={open} onClick={e => { e.stopPropagation(); byPointer.current = e.detail > 0; open ? close() : setOpen(true); }} />
    {open && <Portal><div ref={menu} className="mist-menu mist-action-menu" role="menu" tabIndex={-1} aria-label={uiText(label)} style={position}
      onKeyDown={e => { if (['ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); const down = e.key === 'ArrowDown'; move(active < 0 ? (down ? 0 : items.length - 1) : (active + (down ? 1 : -1) + items.length) % items.length); } else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close(); } }}>
      {items.map((it, i) => <button key={it.label} type="button" role="menuitem" tabIndex={i === active ? 0 : -1} data-tone={it.tone} onFocus={() => setActive(i)} onClick={e => { e.stopPropagation(); close(false); it.onSelect(); }}>{it.icon && <Icon icon={it.icon} size="sm" />}{uiText(it.label)}</button>)}
    </div></Portal>}
  </span>;
}

/* ───────────── Toast ───────────── */
type ToastState = { id: number; text: string; tone?: 'ok' | 'bad' } | null;
const ToastCtx = React.createContext<(text: string, tone?: 'ok' | 'bad') => void>(() => {});
/** 在 MistRoot 内包一层即可，任何组件 useToast()('已保存') */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [t, setT] = React.useState<ToastState>(null);
  const timer = React.useRef<number | undefined>(undefined);
  React.useEffect(() => () => { window.clearTimeout(timer.current); }, []);
  React.useEffect(() => installUiSoundActivation(), []);
  const show = React.useCallback((text: string, tone?: 'ok' | 'bad') => {
    window.clearTimeout(timer.current); setT({ id: Date.now(), text, tone });
    if (tone === 'bad') playFeedbackSound('failure');
    timer.current = window.setTimeout(() => setT(null), 2600);
  }, []);
  return <ToastCtx.Provider value={show}>{uiText(children)}{t && <Portal><div key={t.id} className="mist-toast" role="status" data-tone={t.tone === 'bad' ? 'bad' : undefined}><Icon icon={t.tone === 'bad' ? AlertCircle : CircleCheck} size="sm" />{t.text}</div></Portal>}</ToastCtx.Provider>;
}
export const useToast = () => React.useContext(ToastCtx);

/** Keep feedback from unconnected reference pages visibly scoped as a preview. */
export function ToastScope({ children, prefix }: { children: React.ReactNode; prefix?: string }) {
  const show = React.useContext(ToastCtx);
  const scoped = React.useCallback((text: string, tone?: 'ok' | 'bad') => show(prefix ? `${prefix}：${text}` : text, tone), [show, prefix]);
  return <ToastCtx.Provider value={scoped}>{uiText(children)}</ToastCtx.Provider>;
}
