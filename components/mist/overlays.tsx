import { uiText, ui } from '../../services/interfaceLanguage';
import React from 'react';
import { createPortal } from 'react-dom';
import type { LucideIcon } from 'lucide-react';
import { AlertCircle, ChevronDown, CircleCheck, Search, X } from 'lucide-react';
import {
  FLOATING_DROPDOWN_SELECTOR,
  hasVisibleFloatingDropdown,
  hasVisibleTooltip,
  isFloatingRoleOverlay,
  isOverlayNodeVisible,
  useMistPortalTarget,
} from './shell';
import { EmptyState, Icon, IconButton, Kbd, Tile } from './primitives';
import { installUiSoundActivation, playFeedbackSound } from '../../services/uiSoundService';

/** True inside a Dialog or Drawer: page-level feedback there must stay in the overlay, not go to the shell behind the scrim. */
export const InModalContext = React.createContext(false);
export const useInModal = () => React.useContext(InModalContext);

const modalStack: HTMLElement[] = [];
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

const FLOATING_COPILOT_SELECTOR = '.mist-ai-float, .mist-ai-capsule, .mist-guide-card, .mist-ui-agent-bar, .mist-ai-takeover-dock';

function inFloatingCopilot(target: Node | null): boolean {
  const el = target instanceof Element ? target : target?.parentElement ?? null;
  return Boolean(el?.closest(FLOATING_COPILOT_SELECTOR));
}

function inToast(target: Node | null): boolean {
  const el = target instanceof Element ? target : target?.parentElement ?? null;
  return Boolean(el?.closest('.mist-toast'));
}

function hasExpandedAiFloat(): boolean {
  const floats = document.querySelectorAll<HTMLElement>('.mist-ai-float');
  for (const el of floats) {
    if (!el.isConnected || el.closest('[hidden], [inert]')) continue;
    const style = window.getComputedStyle(el);
    if (style.display !== 'none' && style.visibility !== 'hidden') return true;
  }
  return false;
}

function isFocusableElementVisible(el: HTMLElement): boolean {
  if (!el.isConnected || el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  for (let cur: HTMLElement | null = el; cur; cur = cur.parentElement) {
    const style = window.getComputedStyle(cur);
    const overlaidNativeControl = cur === el && Boolean(
      el.closest('.mist-select-native, .mist-switch, .mist-check, .mist-slider-input')
      && (el.classList.contains('mist-select-native') || el.classList.contains('mist-slider-input') || el.tagName.toLowerCase() === 'input'),
    );
    if (style.display === 'none' || style.visibility === 'hidden' || (!overlaidNativeControl && style.opacity === '0')) return false;
  }
  return true;
}

function tryFocusElement(el: HTMLElement | null): boolean {
  if (!el || !isFocusableElementVisible(el) || el.matches(':disabled')) return false;
  try {
    el.focus();
  } catch {
    return false;
  }
  return document.activeElement === el;
}

const FLOATING_OVERLAY_SELECTOR =
  `${FLOATING_DROPDOWN_SELECTOR}, .mist-guide-card, [role="dialog"][aria-modal="true"]`;

function hasOtherVisibleFloatingDropdown(owner: HTMLElement): boolean {
  const overlays = document.querySelectorAll<HTMLElement>(
    `${FLOATING_DROPDOWN_SELECTOR}, [role="listbox"], [role="menu"]`,
  );
  for (const el of overlays) {
    if (el === owner || modalStack.includes(el)) continue;
    const ownedByCurrent = owner.contains(el) || (Boolean(owner.id) && el.dataset.mistOwner === owner.id);
    if (!ownedByCurrent) continue;
    if (isFloatingRoleOverlay(el)) return true;
  }
  return false;
}

/** 顶层浮层独占 Esc/焦点，关闭后回到触发器；允许自身的 portal 菜单与顶层悬浮小竹/引导浮卡。 */
export function useModalFocus(open: boolean, onClose: () => void, ref: React.RefObject<HTMLElement | null>) {
  const target = useMistPortalTarget();
  const cb = React.useRef(onClose);
  React.useLayoutEffect(() => {
    cb.current = onClose;
  }, [onClose]);
  React.useLayoutEffect(() => {
    const node = ref.current;
    if (!open || !node) return;
    const prev = document.activeElement as HTMLElement | null;
    modalStack.push(node);
    const isTop = () => modalStack.at(-1) === node;
    const focusFirst = () => (focusableIn(node)[0] ?? node).focus();
    const h = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.key === 'Process') return;
      if (!isTop()) return;
      const targetNode = e.target as Node | null;
      const inOwnedMenu = Boolean(ownedMenu(node, targetNode));
      if (e.key === 'Escape') {
        if (inOwnedMenu) return;
        if (e.defaultPrevented || hasVisibleTooltip() || hasOtherVisibleFloatingDropdown(node)) return;
        if (inToast(targetNode)) return;
        const topModal = modalStack.at(-1);
        if (hasExpandedAiFloat() && (inFloatingCopilot(targetNode) || !topModal || topModal.classList.contains('mist-ai-float'))) return;
        e.preventDefault(); e.stopImmediatePropagation(); cb.current(); return;
      }
      if (e.key !== 'Tab') return;
      // Only defer Tab to an external portal menu owned by this modal (e.g. Select/DateInput/ActionMenu);
      // in-modal comboboxes with aria-expanded="true" (such as AutocompleteInput) stay inside the modal trap.
      if (targetNode && !node.contains(targetNode) && inOwnedMenu) return;
      if (inFloatingCopilot(targetNode) || inFloatingCopilot(document.activeElement) || inToast(targetNode) || inToast(document.activeElement)) return;
      const items = focusableIn(node), first = items[0], last = items.at(-1);
      if (!first || (e.shiftKey && (document.activeElement === first || document.activeElement === node)) || (!e.shiftKey && document.activeElement === last) || !node.contains(document.activeElement)) {
        e.preventDefault(); (e.shiftKey ? last : first)?.focus();
        if (!first) node.focus();
      }
    };
    const onFocus = (e: FocusEvent) => {
      if (isTop() && !node.contains(e.target as Node) && !ownedMenu(node, e.target as Node) && !inFloatingCopilot(e.target as Node) && !inToast(e.target as Node)) {
        focusFirst();
      }
    };
    document.addEventListener('keydown', h, true);
    document.addEventListener('focusin', onFocus);
    focusFirst();
    return () => {
      document.removeEventListener('keydown', h, true);
      document.removeEventListener('focusin', onFocus);
      const i = modalStack.indexOf(node); if (i >= 0) modalStack.splice(i, 1);
      const restoreFocus = () => {
        const top = modalStack.at(-1);
        if (prev && prev !== document.body && prev.isConnected && (!top || top.contains(prev))) {
          if (tryFocusElement(prev)) return;
        }
        if (top) {
          tryFocusElement(focusableIn(top)[0] ?? top);
        } else if (prev && prev !== document.body) {
          const main = document.querySelector<HTMLElement>('main[tabindex], [role="main"][tabindex], .mist-main[tabindex], .mist-page[tabindex]');
          if (main) tryFocusElement(main);
        }
      };
      restoreFocus();
      // React's close commit may subsequently restore its old BODY selection.
      // Retry only while focus is unclaimed; never override a new page or modal.
      queueMicrotask(() => {
        if (document.activeElement === document.body || !document.activeElement) restoreFocus();
      });
    };
  }, [open, ref, target]);
}
/** 浮层统一挂到 .mist-root 内（保证 token 生效），没有则挂 body。 */
export function Portal({ children }: { children: React.ReactNode }) {
  const target = useMistPortalTarget();
  return createPortal(children, target ?? document.body);
}

/* ───────────── Dialog ───────────── */
export type DialogProps = { open: boolean; onClose: () => void; title: React.ReactNode; preserveTitle?: boolean; description?: React.ReactNode; preserveDescription?: boolean; icon?: LucideIcon; tone?: 'accent' | 'bad' | 'warn' | 'ok'; children?: React.ReactNode; footer?: React.ReactNode; width?: number };
/** 居中弹窗：只用于需要打断的确认（删除、提交不可撤回操作）。普通编辑用 Drawer 或页内表单。 */
export function Dialog({ open, onClose, title, preserveTitle = false, description, preserveDescription = false, icon, tone = 'accent', children, footer, width }: DialogProps) {
  const ref = React.useRef<HTMLDivElement>(null);
  const id = React.useId();
  useModalFocus(open, onClose, ref);
  if (!open) return null;
  return <Portal><div className="mist-scrim" onClick={onClose} />
    <div ref={ref} id={id} tabIndex={-1} className="mist-dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={description ? `${id}-description` : undefined} style={width ? { width: `min(${width}px, calc(92vw - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)))` } : undefined}>
      <div className="mist-dialog-h">{icon && <Tile icon={icon} tone={tone} />}<div style={{ flex: 1 }}><div id={`${id}-title`} className="mist-h2">{preserveTitle ? title : uiText(title)}</div>{description && <p id={`${id}-description`}>{preserveDescription ? description : uiText(description)}</p>}</div><IconButton icon={X} label="关闭" size="sm" onClick={onClose} /></div>
      {children && <div className="mist-dialog-body"><InModalContext.Provider value={true}>{uiText(children)}</InModalContext.Provider></div>}
      {footer && <div className="mist-dialog-foot">{footer}</div>}
    </div></Portal>;
}

/* ───────────── Drawer ───────────── */
export type DrawerProps = { open: boolean; onClose: () => void; title: React.ReactNode; preserveTitle?: boolean; sub?: React.ReactNode; preserveSub?: boolean; leading?: React.ReactNode; tone?: 'ai'; size?: 'md' | 'lg' | 'xl'; children: React.ReactNode; footer?: React.ReactNode; bodyless?: boolean };
/** 右侧抽屉：快速查看/编辑记录、AI 助手。不离开当前列表。 */
export function Drawer({ open, onClose, title, preserveTitle = false, sub, preserveSub = false, leading, tone, size, children, footer, bodyless }: DrawerProps) {
  const ref = React.useRef<HTMLElement>(null);
  const id = React.useId();
  useModalFocus(open, onClose, ref);
  if (!open) return null;
  return <Portal><div className="mist-scrim" onClick={onClose} />
    <aside ref={ref} id={id} tabIndex={-1} className="mist-drawer" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={sub ? `${id}-description` : undefined} data-size={size === 'lg' || size === 'xl' ? size : undefined}>
      <div className="mist-drawer-h" data-tone={tone}>{leading}<div><b id={`${id}-title`}>{preserveTitle ? title : uiText(title)}</b>{sub && <small id={`${id}-description`}>{preserveSub ? sub : uiText(sub)}</small>}</div><IconButton icon={X} label="关闭" onClick={onClose} /></div>
      <InModalContext.Provider value={true}>{bodyless ? children : <div className="mist-drawer-body">{uiText(children)}</div>}
      {footer && <div className="mist-drawer-foot">{footer}</div>}</InModalContext.Provider>
    </aside></Portal>;
}

/* ───────────── Command Palette ───────────── */
export type CommandItem = { id: string; group: string; label: string; hint?: string; hintMono?: boolean; icon?: LucideIcon; image?: string; keywords?: string; preserveLabel?: boolean; preserveHint?: boolean; run: () => void };

function scoreCommandItem(item: CommandItem, query: string, tokens: readonly string[]): number | null {
  const rawLabel = (item.label || '').toLowerCase();
  const locLabel = item.preserveLabel ? rawLabel : (uiText(item.label) || '').toLowerCase();
  const rawHint = (item.hint ?? '').toLowerCase();
  const locHint = item.preserveHint ? rawHint : (uiText(item.hint ?? '') || '').toLowerCase();
  const keywords = (item.keywords ?? '').toLowerCase();
  const group = `${item.group || ''} ${uiText(item.group || '')}`.toLowerCase();
  const labels = rawLabel === locLabel ? [rawLabel] : [rawLabel, locLabel];
  const hints = rawHint === locHint ? [rawHint] : [rawHint, locHint];
  const haystack = `${labels.join(' ')} ${hints.join(' ')} ${keywords} ${group}`;
  if (!tokens.every(t => haystack.includes(t))) return null;
  if (item.id === 'search-all') return 10;
  if (labels.some(l => l === query)) return 100;
  if (labels.some(l => l.startsWith(query))) return 80;
  if (labels.some(l => l.includes(query))) return 60;
  if (labels.some(l => tokens.every(t => l.includes(t)))) return 50;
  if (hints.some(h => h === query)) return 45;
  if (hints.some(h => h.startsWith(query))) return 42;
  if (hints.some(h => h.includes(query))) return 40;
  if (hints.some(h => tokens.every(t => h.includes(t)))) return 35;
  if (tokens.some(t => labels.some(l => l.includes(t)))) return 30;
  return 20;
}

const AI_GUIDE_MAX_OPTIONS = 60;
const AI_GUIDE_MAX_OPTION_LEN = 48;

function serializeAiGuideOptions(labels: readonly string[]): string | undefined {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of labels) {
    if (out.length >= AI_GUIDE_MAX_OPTIONS) break;
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const clipped = text.length > AI_GUIDE_MAX_OPTION_LEN ? `${text.slice(0, AI_GUIDE_MAX_OPTION_LEN - 1)}…` : text;
    if (seen.has(clipped)) continue;
    seen.add(clipped);
    out.push(clipped);
  }
  return out.length ? JSON.stringify(out) : undefined;
}

/** ⌘K 命令面板：搜索跳转 + 操作。↑↓ / Home / End 选择，↵ 执行，Esc 关闭。 */
export function CommandPalette({ open, onClose, items, query, onQueryChange, placeholder = '搜索开发案、订单、客户，或输入命令…' }: { open: boolean; onClose: () => void; items: CommandItem[]; query?: string; onQueryChange?: (query: string) => void; placeholder?: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const activeItemRef = React.useRef<HTMLButtonElement>(null);
  const id = React.useId();
  const [internalQuery, setInternalQuery] = React.useState('');
  const queryChanged = React.useRef(onQueryChange);
  React.useLayoutEffect(() => {
    queryChanged.current = onQueryChange;
  }, [onQueryChange]);
  const q = query ?? internalQuery;
  const setQ = (next: string) => { setInternalQuery(next); queryChanged.current?.(next); };
  const [active, setActive] = React.useState(0);
  useModalFocus(open, onClose, ref);
  React.useEffect(() => { if (open) { setQ(''); setActive(0); } }, [open]);
  const filtered = React.useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return items;
    const tokens = s.split(/\s+/).filter(Boolean);
    const ranked: Array<{ item: CommandItem; score: number; index: number }> = [];
    items.forEach((item, index) => {
      const score = scoreCommandItem(item, s, tokens);
      if (score !== null) ranked.push({ item, score, index });
    });
    ranked.sort((a, b) => b.score - a.score || a.index - b.index);
    return ranked.map(entry => entry.item);
  }, [q, items]);
  const hasQuery = q.trim().length > 0;
  const directFiltered = React.useMemo(() => hasQuery ? filtered.filter(x => x.id !== 'search-all') : filtered, [hasQuery, filtered]);
  const noDirectMatch = hasQuery && directFiltered.length === 0;
  const groups = React.useMemo(() => [...new Set(filtered.map(x => x.group))], [filtered]);
  const flat = React.useMemo(() => groups.flatMap(g => filtered.filter(x => x.group === g).slice(0, 6)), [groups, filtered]);
  const safeActive = flat.length ? Math.min(Math.max(active, 0), flat.length - 1) : -1;
  React.useEffect(() => {
    if (flat.length && active >= flat.length) setActive(flat.length - 1);
    else if (!flat.length && active !== 0) setActive(0);
  }, [flat.length, active]);
  const activeId = safeActive >= 0 ? flat[safeActive]?.id : undefined;
  React.useEffect(() => {
    if (!open || safeActive < 0) return;
    activeItemRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open, safeActive, activeId]);
  const composingRef = React.useRef(false);
  const compositionEndAtRef = React.useRef<number | null>(null);
  if (!open) return null;
  const listboxId = `${id}-listbox`;
  const activeOptionId = safeActive >= 0 ? `${id}-opt-${safeActive}` : undefined;
  const aiGuideOptions = serializeAiGuideOptions(flat.map(it => it.preserveLabel ? it.label : uiText(it.label)));
  const exec = (it?: CommandItem) => { if (!it) return; onClose(); it.run(); };
  return <Portal><div className="mist-scrim" onClick={onClose} />
    <div ref={ref} id={id} tabIndex={-1} className="mist-palette" role="dialog" aria-modal="true" aria-label={uiText("搜索")}>
      <div className="mist-palette-q"><Icon icon={Search} /><input autoFocus value={q} placeholder={uiText(placeholder)} aria-label={uiText(placeholder)}
        role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={listboxId} aria-activedescendant={activeOptionId}
        data-ai-guide-options={aiGuideOptions}
        onCompositionStart={() => { composingRef.current = true; }}
        onCompositionEnd={() => { composingRef.current = false; compositionEndAtRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now(); }}
        onBlur={() => { composingRef.current = false; }}
        onChange={e => { setQ(e.target.value); setActive(0); }}
        onKeyDown={e => {
          const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
          const afterComposition = compositionEndAtRef.current !== null && now - compositionEndAtRef.current >= 0 && now - compositionEndAtRef.current < 120;
          if (e.nativeEvent.isComposing || e.keyCode === 229 || e.nativeEvent.keyCode === 229 || e.key === 'Process' || composingRef.current || (e.key === 'Enter' && afterComposition)) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); if (flat.length) setActive(a => Math.min(flat.length - 1, a + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); if (flat.length) setActive(a => Math.max(0, a - 1)); }
          else if (e.key === 'Home') { if (flat.length) { e.preventDefault(); setActive(0); } }
          else if (e.key === 'End') { if (flat.length) { e.preventDefault(); setActive(flat.length - 1); } }
          else if (e.key === 'Enter') { e.preventDefault(); exec(safeActive >= 0 ? flat[safeActive] : undefined); }
        }} /><Kbd>ESC</Kbd></div>
      <div className="mist-palette-list">
        {(noDirectMatch || !flat.length) && <div role="status"><EmptyState icon={Search} title="未找到匹配结果" compact /></div>}
        <div id={listboxId} role="listbox" aria-label={uiText("搜索结果")}>
          {flat.length > 0 && groups.map((g, gi) => <div key={g} className="mist-palette-grp" role="group" aria-labelledby={`${id}-grp-${gi}`}><small id={`${id}-grp-${gi}`}>{uiText(g)}</small>
            {filtered.filter(x => x.group === g).slice(0, 6).map(it => { const idx = flat.indexOf(it); const isActive = idx === safeActive; return (
              <button key={it.id} id={`${id}-opt-${idx}`} ref={isActive ? activeItemRef : undefined} type="button" role="option" tabIndex={-1} aria-selected={isActive} className="mist-palette-it" data-active={isActive || undefined} onMouseEnter={() => setActive(idx)} onClick={() => exec(it)}>
                <span className="mist-tile">{it.image ? <img src={it.image} alt="" /> : it.icon && <Icon icon={it.icon} size="sm" />}</span>{it.preserveLabel ? it.label : uiText(it.label)}{it.hint && <small className={it.hintMono ? 'mist-mono' : undefined}>{it.preserveHint ? it.hint : uiText(it.hint)}</small>}
              </button>); })}
          </div>)}
        </div>
      </div>
      <div className="mist-palette-ft"><span>{uiText("↑↓ 选择")}</span><span>{uiText("↵ 打开")}</span><span>{uiText("⌘K 随时唤起")}</span></div>
    </div></Portal>;
}

function isControlDisabledByFieldset(el: HTMLElement | null): boolean {
  if (!el) return false;
  try { if (el.matches(':disabled')) return true; } catch { /* ignore */ }
  let cur: HTMLElement | null = el.parentElement;
  while (cur) {
    if (cur.tagName === 'FIELDSET' && (cur as HTMLFieldSetElement).disabled) {
      const firstLegend = Array.from(cur.children).find(child => child.tagName === 'LEGEND');
      if (!firstLegend || !firstLegend.contains(el)) return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

/* ───────────── Dropdown (Chip + Menu) ───────────── */
const isImeComposing = (e: React.KeyboardEvent) => Boolean(e.nativeEvent.isComposing || e.keyCode === 229 || e.key === 'Process');

/** 筛选下拉：portal 菜单；方向键/Home/End 导航，Esc 回到触发器，Tab 接续下一控件。 */
export function Dropdown<V extends string>({ label, preserveLabel = false, value, options, onChange, disabled = false }: { label: React.ReactNode; preserveLabel?: boolean; value: V; options: Array<{ value: V; label: string; preserveLabel?: boolean }>; onChange: (v: V) => void; disabled?: boolean }) {
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const [position, setPosition] = React.useState<React.CSSProperties>({ left: 0, top: 0 });
  const trigger = React.useRef<HTMLButtonElement>(null);
  const menu = React.useRef<HTMLDivElement>(null);
  const target = useMistPortalTarget();
  const id = React.useId();
  const safeActive = options.length > 0 ? Math.min(Math.max(0, active), options.length - 1) : -1;
  const isEffectivelyDisabled = () => Boolean(disabled || isControlDisabledByFieldset(trigger.current));
  const close = (restoreFocus = true) => { setOpen(false); if (restoreFocus && !isEffectivelyDisabled()) trigger.current?.focus(); };
  const show = () => { if (isEffectivelyDisabled()) return; setActive(Math.max(0, options.findIndex(o => o.value === value))); setOpen(true); };
  const moveTo = (index: number) => { setActive(index); menu.current?.querySelectorAll<HTMLButtonElement>('button')[index]?.focus(); };
  const activeRef = React.useRef(safeActive);
  React.useLayoutEffect(() => {
    activeRef.current = safeActive;
  }, [safeActive]);
  const wasOpenRef = React.useRef(false);
  React.useEffect(() => {
    if (open && (disabled || isControlDisabledByFieldset(trigger.current))) setOpen(false);
  }, [open, disabled]);
  React.useEffect(() => {
    if (!open) return;
    if (options.length === 0) {
      if (active !== -1) setActive(-1);
      menu.current?.focus();
    } else if (active < 0 || active >= options.length) {
      setActive(options.length - 1);
    }
  }, [open, active, options.length]);
  React.useEffect(() => {
    if (!open) return;
    const node = trigger.current;
    if (!node) return;
    if (isControlDisabledByFieldset(node)) { setOpen(false); return; }
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      if (isControlDisabledByFieldset(trigger.current)) setOpen(false);
    });
    let cur: HTMLElement | null = node.parentElement;
    let observed = false;
    while (cur) {
      if (cur.tagName === 'FIELDSET') {
        observer.observe(cur, { attributes: true, attributeFilter: ['disabled'] });
        observed = true;
      }
      cur = cur.parentElement;
    }
    return observed ? () => observer.disconnect() : undefined;
  }, [open]);
  React.useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = trigger.current?.getBoundingClientRect();
      if (!anchor) return;
      const width = Math.min(Math.max(200, anchor.width), Math.max(0, window.innerWidth - 16));
      const height = menu.current?.getBoundingClientRect().height ?? 0;
      const below = anchor.bottom + 6;
      const viewportHeightUnit = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('height', '100dvh') ? '100dvh' : '100vh';
      setPosition({ left: Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8)), top: below + height <= window.innerHeight - 8 ? below : Math.max(8, anchor.top - height - 6), minWidth: width, maxWidth: 'calc(100vw - 16px)', maxHeight: `calc(${viewportHeightUnit} - 16px)`, overflowY: 'auto' });
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && menu.current?.contains(e.target)) return;
      place();
    };
    place();
    window.addEventListener('resize', place); window.addEventListener('scroll', onScroll, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', onScroll, true); };
  }, [open, target]);
  React.useLayoutEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      const firstBtn = menu.current?.querySelectorAll<HTMLButtonElement>('button')[activeRef.current];
      if (firstBtn) firstBtn.focus();
      else menu.current?.focus();
    }
  }, [open, target]);
  React.useEffect(() => {
    if (!open) return;
    const h = (e: PointerEvent) => { if (typeof e.button === 'number' && e.button !== 0) return; if (!trigger.current?.contains(e.target as Node) && !menu.current?.contains(e.target as Node)) setOpen(false); };
    const onFocusIn = (e: FocusEvent) => {
      const targetNode = e.target as HTMLElement | null;
      if (!targetNode || trigger.current?.contains(targetNode) || menu.current?.contains(targetNode)) return;
      const modal = targetNode.closest<HTMLElement>('[role="dialog"][aria-modal="true"]');
      if (modal && !modal.contains(trigger.current)) setOpen(false);
    };
    document.addEventListener('pointerdown', h);
    document.addEventListener('focusin', onFocusIn);
    return () => { document.removeEventListener('pointerdown', h); document.removeEventListener('focusin', onFocusIn); };
  }, [open]);
  const optionLabel = (option: { label: string; preserveLabel?: boolean }) => option.preserveLabel ? option.label : uiText(option.label);
  const current = options.find(o => o.value === value);
  const aiGuideOptions = serializeAiGuideOptions(options.map(optionLabel));
  const aiGuideValue = current ? optionLabel(current).replace(/\s+/g, ' ').trim() || undefined : undefined;
  const aiGuideLabel = typeof label === 'string' ? (preserveLabel ? label : uiText(label)).replace(/\s+/g, ' ').trim() || undefined : undefined;
  return (
    <div className="mist-menu-wrap">
      <button ref={trigger} id={`${id}-trigger`} type="button" disabled={disabled} className="mist-chip" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        data-ai-guide-label={aiGuideLabel} data-ai-guide-options={aiGuideOptions} data-ai-guide-value={aiGuideValue}
        onClick={() => open ? close() : show()} onKeyDown={e => { if (isImeComposing(e)) return; if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (isEffectivelyDisabled()) return; e.preventDefault(); show(); } }}>{preserveLabel ? label : uiText(label)}<b>{current ? optionLabel(current) : undefined}</b><Icon icon={ChevronDown} size="xs" /></button>
      {open && <Portal><div ref={menu} id={id} tabIndex={-1} className="mist-menu" role="menu" aria-labelledby={`${id}-trigger`} style={position}
        data-mist-owner={trigger.current?.closest('[role="dialog"]')?.id || undefined}
        onKeyDown={e => {
          if (isImeComposing(e)) return;
          if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
            e.preventDefault();
            if (!options.length) return;
            const cur = safeActive >= 0 ? safeActive : 0;
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? options.length - 1 : (cur + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
            moveTo(next);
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
        {options.map((o, index) => <button key={o.value} type="button" role="menuitemradio" tabIndex={index === safeActive ? 0 : -1} aria-checked={o.value === value}
          onFocus={() => setActive(index)} onClick={() => { if (isEffectivelyDisabled()) { close(false); return; } onChange(o.value); close(); }}>{optionLabel(o)}</button>)}
      </div></Portal>}
    </div>
  );
}

/* ───────────── ActionMenu (IconButton + Menu) ───────────── */
/** 行内“更多”菜单：图标按钮触发，portal 菜单；方向键导航，Esc 关闭并回到触发器。 */
export type ActionMenuItem = { label: string; preserveLabel?: boolean; icon?: LucideIcon; tone?: 'bad'; disabled?: boolean; onSelect: () => void };
export function ActionMenu({ label, preserveLabel = false, icon, items, className, size = 'sm', disabled = false }: { label: string; preserveLabel?: boolean; icon: LucideIcon; items: ActionMenuItem[]; className?: string; size?: 'sm' | 'md'; disabled?: boolean }) {
  const [open, setOpen] = React.useState(false), [active, setActive] = React.useState(0);
  const [position, setPosition] = React.useState<React.CSSProperties>({ left: 0, top: 0 });
  const id = React.useId();
  const wrap = React.useRef<HTMLSpanElement>(null), menu = React.useRef<HTMLDivElement>(null), target = useMistPortalTarget();
  // 鼠标打开时焦点放在菜单本身，不给第一项画键盘焦点框；键盘打开仍直接落到第一项。
  const byPointer = React.useRef(false);
  const trigger = () => wrap.current?.querySelector('button') ?? null;
  const isEffectivelyDisabled = () => Boolean(disabled || isControlDisabledByFieldset(trigger()));
  const close = (restore = true) => { setOpen(false); if (restore && !isEffectivelyDisabled()) trigger()?.focus(); };
  const enabledIndices = items.map((it, idx) => (it.disabled ? -1 : idx)).filter(idx => idx >= 0);
  const enabledKey = enabledIndices.join(',');
  const safeActive = enabledIndices.includes(active) ? active : (enabledIndices[0] ?? -1);
  React.useEffect(() => {
    if (!open) return;
    if (active >= 0 && !enabledIndices.includes(active)) {
      setActive(enabledIndices[0] ?? -1);
    }
  }, [open, active, enabledKey]);
  React.useEffect(() => {
    if (open && (disabled || isControlDisabledByFieldset(trigger()))) setOpen(false);
  }, [open, disabled]);
  React.useEffect(() => {
    if (!open) return;
    const node = trigger();
    if (!node) return;
    if (isControlDisabledByFieldset(node)) { setOpen(false); return; }
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      if (isControlDisabledByFieldset(trigger())) setOpen(false);
    });
    let cur: HTMLElement | null = node.parentElement;
    let observed = false;
    while (cur) {
      if (cur.tagName === 'FIELDSET') {
        observer.observe(cur, { attributes: true, attributeFilter: ['disabled'] });
        observed = true;
      }
      cur = cur.parentElement;
    }
    return observed ? () => observer.disconnect() : undefined;
  }, [open]);
  React.useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const a = trigger()?.getBoundingClientRect(); if (!a) return;
      const h = menu.current?.getBoundingClientRect().height ?? 0, w = menu.current?.getBoundingClientRect().width ?? 200;
      const viewportHeightUnit = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && !CSS.supports('height', '100dvh') ? '100vh' : '100dvh';
      setPosition({ left: Math.max(8, Math.min(a.right - w, window.innerWidth - w - 8)), top: a.bottom + 6 + h <= window.innerHeight - 8 ? a.bottom + 6 : Math.max(8, a.top - h - 6), maxHeight: `calc(${viewportHeightUnit} - 16px)`, maxWidth: 'calc(100vw - 16px)', overflowY: 'auto' });
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && menu.current?.contains(e.target)) return;
      place();
    };
    place();
    if (byPointer.current || enabledIndices.length === 0) { menu.current?.focus(); setActive(-1); } else { const first = enabledIndices[0]; menu.current?.querySelectorAll<HTMLButtonElement>('button')[first]?.focus(); setActive(first); }
    window.addEventListener('resize', place); window.addEventListener('scroll', onScroll, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', onScroll, true); };
  }, [open, target]);
  React.useEffect(() => {
    if (!open) return;
    const h = (e: PointerEvent) => { if (typeof e.button === 'number' && e.button !== 0) return; if (!wrap.current?.contains(e.target as Node) && !menu.current?.contains(e.target as Node)) setOpen(false); };
    const onFocusIn = (e: FocusEvent) => {
      const targetNode = e.target as HTMLElement | null;
      if (!targetNode || wrap.current?.contains(targetNode) || menu.current?.contains(targetNode)) return;
      const modal = targetNode.closest<HTMLElement>('[role="dialog"][aria-modal="true"]');
      if (modal && !modal.contains(wrap.current)) setOpen(false);
    };
    document.addEventListener('pointerdown', h);
    document.addEventListener('focusin', onFocusIn);
    return () => { document.removeEventListener('pointerdown', h); document.removeEventListener('focusin', onFocusIn); };
  }, [open]);
  const move = (i: number) => { setActive(i); menu.current?.querySelectorAll<HTMLButtonElement>('button')[i]?.focus(); };
  const aiGuideOptions = serializeAiGuideOptions(
    items.filter(it => !it.disabled).map(it => it.preserveLabel ? it.label : uiText(it.label)),
  );
  return <span ref={wrap} className={'mist-menu-wrap' + (className ? ' ' + className : '')} data-open={open || undefined}>
    <IconButton size={size} icon={icon} label={label} preserveLabel={preserveLabel} disabled={disabled} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} data-ai-guide-options={aiGuideOptions} onClick={e => { e.stopPropagation(); if (isEffectivelyDisabled()) return; byPointer.current = e.detail > 0; open ? close() : setOpen(true); }} />
    {open && <Portal><div ref={menu} id={id} className="mist-menu mist-action-menu" role="menu" tabIndex={-1} aria-label={preserveLabel ? label : uiText(label)} style={position}
      data-mist-owner={trigger()?.closest('[role="dialog"]')?.id || undefined}
      onKeyDown={e => {
        if (isImeComposing(e)) return;
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) { e.preventDefault(); if (!enabledIndices.length) return; const curPos = enabledIndices.indexOf(active); const nextPos = e.key === 'Home' ? 0 : e.key === 'End' ? enabledIndices.length - 1 : (() => { const down = e.key === 'ArrowDown'; return curPos < 0 ? (down ? 0 : enabledIndices.length - 1) : (curPos + (down ? 1 : -1) + enabledIndices.length) % enabledIndices.length; })(); move(enabledIndices[nextPos]); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
        else if (e.key === 'Tab') {
          const btn = trigger();
          const scope = btn?.closest<HTMLElement>('[role="dialog"]') ?? document.body;
          const focusable = focusableIn(scope).filter(el => !menu.current?.contains(el));
          const idx = btn ? focusable.indexOf(btn) : -1;
          const next = focusable[idx + (e.shiftKey ? -1 : 1)] ?? (scope !== document.body ? (e.shiftKey ? focusable.at(-1) : focusable[0]) : undefined);
          if (next) { e.preventDefault(); close(false); next.focus(); } else close();
        }
      }}>
      {items.map((it, i) => <button key={`${it.label}-${i}`} type="button" role="menuitem" disabled={it.disabled} tabIndex={!it.disabled && i === safeActive ? 0 : -1} data-tone={it.tone} onFocus={() => { if (!it.disabled) setActive(i); }} onClick={e => { e.stopPropagation(); if (it.disabled || isEffectivelyDisabled()) { close(false); return; } close(false); it.onSelect(); }}>{it.icon && <Icon icon={it.icon} size="sm" />}{it.preserveLabel ? it.label : uiText(it.label)}</button>)}
    </div></Portal>}
  </span>;
}

/* ───────────── Toast ───────────── */
type ToastState = { id: number; text: string; tone?: 'ok' | 'bad' } | null;
const ToastCtx = React.createContext<(text: string, tone?: 'ok' | 'bad') => void>(() => {});
/** 在 MistRoot 内包一层即可，任何组件 useToast()('已保存') */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [t, setT] = React.useState<ToastState>(null);
  const seq = React.useRef(0);
  const timer = React.useRef<number | undefined>(undefined);
  const remaining = React.useRef(0);
  const startedAt = React.useRef(0);
  const hovered = React.useRef(false);
  const focused = React.useRef(false);
  const active = React.useRef(false);

  const clearTimer = React.useCallback(() => {
    if (timer.current !== undefined) {
      window.clearTimeout(timer.current);
      timer.current = undefined;
    }
  }, []);

  const dismiss = React.useCallback(() => {
    active.current = false;
    clearTimer();
    remaining.current = 0;
    hovered.current = false;
    focused.current = false;
    setT(null);
  }, [clearTimer]);

  const startTimer = React.useCallback((ms: number) => {
    clearTimer();
    const delay = Math.max(0, ms);
    remaining.current = delay;
    startedAt.current = Date.now();
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      active.current = false;
      remaining.current = 0;
      hovered.current = false;
      focused.current = false;
      setT(null);
    }, delay);
  }, [clearTimer]);

  const pause = React.useCallback(() => {
    if (timer.current === undefined) return;
    const elapsed = Math.max(0, Date.now() - startedAt.current);
    remaining.current = Math.max(0, remaining.current - elapsed);
    clearTimer();
  }, [clearTimer]);

  const resume = React.useCallback(() => {
    if (!active.current || hovered.current || focused.current || timer.current !== undefined) return;
    if (remaining.current <= 0) {
      dismiss();
      return;
    }
    startTimer(remaining.current);
  }, [dismiss, startTimer]);

  React.useEffect(() => () => {
    active.current = false;
    clearTimer();
  }, [clearTimer]);
  React.useEffect(() => installUiSoundActivation(), []);

  React.useEffect(() => {
    if (!t) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.key === 'Process') return;
      if (e.key !== 'Escape' || e.defaultPrevented || !active.current) return;
      if (modalStack.length > 0 || hasVisibleTooltip() || hasExpandedAiFloat()) return;
      const target = e.target instanceof Element ? e.target : null;
      if (inFloatingCopilot(target)) return;
      const hasOpenOverlay = hasVisibleFloatingDropdown() || Array.from(document.querySelectorAll<HTMLElement>(
        FLOATING_OVERLAY_SELECTOR,
      )).some(el => !el.closest('[aria-hidden="true"]') && isOverlayNodeVisible(el));
      if (hasOpenOverlay) return;
      e.preventDefault();
      dismiss();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [t, dismiss]);

  const show = React.useCallback((text: string, tone?: 'ok' | 'bad') => {
    clearTimer();
    hovered.current = false;
    focused.current = false;
    active.current = true;
    setT({ id: ++seq.current, text, tone });
    if (tone === 'bad') playFeedbackSound('failure');
    startTimer(tone === 'bad' ? 4500 : 2600);
  }, [clearTimer, startTimer]);

  const toastNode = t && (
    <div
      key={t.id}
      className="mist-toast"
      role={t.tone === 'bad' ? 'alert' : 'status'}
      data-tone={t.tone === 'bad' ? 'bad' : undefined}
      tabIndex={0}
      onMouseEnter={() => { hovered.current = true; pause(); }}
      onMouseLeave={() => { hovered.current = false; resume(); }}
      onFocus={() => { focused.current = true; pause(); }}
      onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          focused.current = false;
          resume();
        }
      }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.keyCode === 229 || e.key === 'Process') return;
        if (e.key === 'Escape' && !e.defaultPrevented && active.current) {
          e.preventDefault();
          e.stopPropagation();
          dismiss();
        }
      }}
    >
      <Icon icon={t.tone === 'bad' ? AlertCircle : CircleCheck} size="sm" />
      <span>{uiText(t.text)}</span>
      {t.tone === 'bad' && (
        <button type="button" className="mist-toast-close" aria-label={uiText('关闭提示')} onClick={dismiss}>
          <Icon icon={X} size="xs" />
        </button>
      )}
    </div>
  );

  return (
    <ToastCtx.Provider value={show}>
      {uiText(children)}
      <Portal>
        <div className="mist-toast-region" aria-live="polite" aria-atomic="true">
          {t && t.tone !== 'bad' ? toastNode : null}
        </div>
        <div className="mist-toast-region" aria-live="assertive" aria-atomic="true">
          {t && t.tone === 'bad' ? toastNode : null}
        </div>
      </Portal>
    </ToastCtx.Provider>
  );
}
export const useToast = () => React.useContext(ToastCtx);

/** Keep feedback from unconnected reference pages visibly scoped as a preview. */
export function ToastScope({ children, prefix }: { children: React.ReactNode; prefix?: string }) {
  const show = React.useContext(ToastCtx);
  const scoped = React.useCallback((text: string, tone?: 'ok' | 'bad') => show(prefix ? `${prefix}：${text}` : text, tone), [show, prefix]);
  return <ToastCtx.Provider value={scoped}>{uiText(children)}</ToastCtx.Provider>;
}
