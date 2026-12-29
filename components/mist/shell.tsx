import { uiText, ui } from '../../services/interfaceLanguage';
import React from 'react';
import {PageBackRegistrationContext} from './pageBack';
import { createPortal } from 'react-dom';
import type { LucideIcon } from 'lucide-react';
import { ArrowLeft, Bell, ChevronDown, ChevronRight, Menu, Moon, PanelLeft, Search, Sun, X } from 'lucide-react';
import { MistMark, MistWordmark } from './MistMark';
import { AIBadge, Avatar, Icon, IconButton, Kbd, plainText } from './primitives';
import { cx, type ThemeMode } from './types';
import { FormFooterTargetContext, FormFooterWidthContext } from './formFooter';

/* ───────────── Shared overlay visibility helpers ───────────── */
export const FLOATING_DROPDOWN_SELECTOR =
  '.mist-menu, .mist-palette, .mist-date-picker, .mist-autocomplete-menu, .mist-select-menu, .mist-select-pop, .mist-dropdown-menu, .mist-date-pop';

export function isOverlayNodeVisible(node: HTMLElement): boolean {
  if (!node.isConnected || node.closest('[hidden], [inert]')) return false;
  for (let cur: HTMLElement | null = node; cur; cur = cur.parentElement) {
    const style = window.getComputedStyle(cur);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
  }
  return true;
}

export function isFloatingRoleOverlay(node: HTMLElement, excludeSelector?: string): boolean {
  if (!node.isConnected || node.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  if (excludeSelector && node.closest(excludeSelector)) return false;
  if (node.matches(FLOATING_DROPDOWN_SELECTOR)) return isOverlayNodeVisible(node);
  const pos = window.getComputedStyle(node).position;
  if (pos !== 'fixed' && pos !== 'absolute') return false;
  return isOverlayNodeVisible(node);
}

export function hasVisibleTooltip(): boolean {
  if (typeof document === 'undefined') return false;
  const tips = document.querySelectorAll<HTMLElement>('.mist-tip');
  for (const node of tips) {
    if (isOverlayNodeVisible(node)) return true;
  }
  return false;
}

export function hasVisibleFloatingDropdown(excludeSelector?: string): boolean {
  if (typeof document === 'undefined') return false;
  const overlays = document.querySelectorAll<HTMLElement>(
    `${FLOATING_DROPDOWN_SELECTOR}, [role="listbox"], [role="menu"]`,
  );
  for (const node of overlays) {
    if (isFloatingRoleOverlay(node, excludeSelector)) return true;
  }
  return false;
}

/* ───────────── Root / Theme ───────────── */
const PortalCtx = React.createContext<HTMLElement | null>(null);
export const useMistPortalTarget = () => React.useContext(PortalCtx);

/**
 * Mist 作用域根节点。所有 Mist 组件必须在它里面（token 只在此作用域生效）。
 * theme 不传 = 跟随宿主（html.dark / [data-theme=dark]）。
 */
export function MistRoot({ theme, children, className, style }: { theme?: ThemeMode; children: React.ReactNode; className?: string; style?: React.CSSProperties }) {
  const [el, setEl] = React.useState<HTMLDivElement | null>(null);
  return (
    <div ref={setEl} className={cx('mist-root', className)} data-theme={theme} style={style}>
      <PortalCtx.Provider value={el}>{uiText(children)}</PortalCtx.Provider>
    </div>
  );
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(
    target.isContentEditable
    || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)
    || target.getAttribute('role') === 'textbox'
    || target.getAttribute('contenteditable') === ''
    || target.getAttribute('contenteditable') === 'true'
    || target.closest('[contenteditable=""], [contenteditable="true"]'),
  );
}

/** 全局快捷键：useHotkey('k', open, { meta: true }) → ⌘K / Ctrl+K */
export function useHotkey(key: string, handler: (e: KeyboardEvent) => void, opts: { meta?: boolean; shift?: boolean } = {}) {
  const cb = React.useRef(handler); cb.current = handler;
  React.useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.key === 'Process' || e.altKey) return;
      const hasMeta = e.metaKey || e.ctrlKey;
      if (Boolean(opts.meta) !== hasMeta) return;
      if (!opts.meta && isEditableTarget(e.target)) return;
      if (opts.shift ? !e.shiftKey : (e.shiftKey && /^[a-z]$/i.test(key))) return;
      if (e.key.toLowerCase() !== key.toLowerCase()) return;
      e.preventDefault(); cb.current(e);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [key, opts.meta, opts.shift]);
}

/* ───────────── Mobile navigation ───────────── */
/** 手机端（≤760px）侧栏改为全屏导航抽屉：由 MistAppShell 持有开关，顶栏菜单按钮打开，侧栏内跳转后关闭。 */
const MobileNavCtx = React.createContext<{ open: boolean; setOpen: (open: boolean, trigger?: HTMLElement | null) => void; triggerRef: React.RefObject<HTMLElement | null> } | null>(null);

const sidebarFocusableSelector = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]';
function sidebarFocusables(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(sidebarFocusableSelector)).filter(el => {
    if (el.tabIndex < 0 || el.closest('[hidden], [inert]') || el.classList.contains('mist-side-toggle')) return false;
    if (el.closest('.mist-nav-group[data-closed] .mist-nav-items')) return false;
    for (let parent: HTMLElement | null = el; parent && parent !== container.parentElement; parent = parent.parentElement) {
      const style = window.getComputedStyle(parent);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
    return true;
  }).sort((a, b) => a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
}

/* ───────────── Sidebar ───────────── */
export type NavItem = { id: string; label: string; icon: LucideIcon; count?: number };
export type NavSection = { id: string; label: string; items: NavItem[]; defaultClosed?: boolean };
export type SidebarPresentationProps = {
  sections: NavSection[];
  activeId: string;
  onNavigate: (id: string) => void;
  onPrefetch?: (id: string) => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** lead：替代首字母方块的前置内容（小组头像串或部门图标容器）。 */
  workspace?: { symbol: string; lead?: React.ReactNode; name: string; caption?: string; onClick?: () => void; expanded?: boolean; disclosure?: React.ReactNode };
  account: { name: string; identityKey?: string; caption?: string; avatarUrl?: string; onClick?: () => void };
  onSearch?: () => void;
  assistant?: { title: string; text: React.ReactNode; activityLabel?: string; onClick: () => void };
};
/** 侧栏（纯展示，无数据依赖）。生产环境用 MistSidebar（已接好模块注册表与权限）。 */
export function MistSidebarPresentation({ sections, activeId, onNavigate, onPrefetch, collapsed, onToggleCollapsed, workspace, account, onSearch, assistant }: SidebarPresentationProps) {
  const [closed, setClosed] = React.useState<Record<string, boolean>>(() => Object.fromEntries(sections.map(s => [s.id, !!s.defaultClosed && !s.items.some(i => i.id === activeId)])));
  const menu = React.useContext(MobileNavCtx), open = !!menu?.open;
  const asideRef = React.useRef<HTMLElement>(null);
  const organizationButton = React.useRef<HTMLButtonElement>(null);
  const organizationPanel = React.useRef<HTMLDivElement>(null);
  const portalTarget = useMistPortalTarget();
  const [organizationPosition, setOrganizationPosition] = React.useState<React.CSSProperties>({});
  const dismissOrganization = (focus = true) => { if (workspace?.expanded) workspace.onClick?.(); if (focus) organizationButton.current?.focus(); };
  React.useLayoutEffect(() => {
    if (!workspace?.expanded || !workspace.disclosure) return;
    const position = () => {
      const rect = organizationButton.current?.getBoundingClientRect(); if (!rect) return;
      const width = Math.min(320, window.innerWidth - 16);
      const top = Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 180));
      setOrganizationPosition({ width, left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), top, maxHeight: window.innerHeight - top - 8, overflowY: 'auto' });
    };
    position();
    (organizationPanel.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? organizationPanel.current?.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? organizationPanel.current)?.focus();
    const onScroll = (event: Event) => { if (organizationPanel.current?.contains(event.target as Node)) return; position(); };
    window.addEventListener('resize', position);
    window.addEventListener('scroll', onScroll, true);
    const outside = (event: PointerEvent) => { if (typeof event.button === 'number' && event.button !== 0) return; if (!organizationPanel.current?.contains(event.target as Node) && !organizationButton.current?.contains(event.target as Node)) dismissOrganization(false); };
    const onFocusIn = (event: FocusEvent) => {
      const targetNode = event.target as HTMLElement | null;
      if (!targetNode || organizationPanel.current?.contains(targetNode) || organizationButton.current?.contains(targetNode)) return;
      const modal = targetNode.closest<HTMLElement>('[role="dialog"][aria-modal="true"]');
      if (modal && !modal.contains(organizationButton.current)) dismissOrganization(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', onFocusIn);
    return () => { window.removeEventListener('resize', position); window.removeEventListener('scroll', onScroll, true); document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', onFocusIn); if (organizationPanel.current?.contains(document.activeElement)) organizationButton.current?.focus(); };
  }, [workspace?.expanded, portalTarget]);
  const organizationPopup = workspace?.disclosure && workspace.expanded ? <div ref={organizationPanel} id="mist-organization" tabIndex={-1} className="mist-menu mist-organization mist-organization-popover" role="menu" aria-label={uiText('组织与小组')} style={organizationPosition} onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key === 'Process') return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); dismissOrganization(); }
    else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); const items = [...(organizationPanel.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
      if (!items.length) return;
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    } else if (event.key === 'Tab') {
      const items = open && asideRef.current
        ? sidebarFocusables(asideRef.current).filter(el => !organizationPanel.current?.contains(el))
        : [...document.querySelectorAll<HTMLElement>(sidebarFocusableSelector)].filter(el =>
          el.tabIndex >= 0
          && !organizationPanel.current?.contains(el)
          && !el.closest('[inert], [hidden], [aria-hidden="true"], .mist-nav-group[data-closed] .mist-nav-items')
          && el.getClientRects().length,
        );
      const index = items.indexOf(organizationButton.current!);
      const delta = event.shiftKey ? -1 : 1;
      const next = items.length && index >= 0 ? (open ? (index + delta + items.length) % items.length : index + delta) : -1;
      const target = next >= 0 && next < items.length ? items[next] : undefined;
      if (target) {
        event.preventDefault();
        dismissOrganization(false);
        target.focus();
      } else {
        dismissOrganization(true);
      }
    }
  }}>{workspace.disclosure}</div> : null;
  const prevTriggerRef = React.useRef<HTMLElement | null>(null);
  const close = () => menu?.setOpen(false);
  const closeRef = React.useRef(close);
  closeRef.current = close;
  const menuRef = React.useRef(menu);
  menuRef.current = menu;
  React.useEffect(() => { close(); }, [activeId]);
  // 手机导航抽屉：任何一次跳转后都收起；打开时锁定焦点于侧栏内，Esc 或关闭后归还触发按钮。
  const within = <A extends unknown[]>(fn?: (...args: A) => void) => fn && ((...args: A) => { close(); fn(...args); });
  React.useLayoutEffect(() => {
    const aside = asideRef.current;
    const hasTopModal = () => Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')).some(el => el !== aside && isOverlayNodeVisible(el));
    const restorePrev = (prev: HTMLElement | null) => {
      if (!prev?.isConnected || hasTopModal()) return;
      const current = document.activeElement;
      if (!current || current === document.body || aside?.contains(current)) {
        prev.focus();
        queueMicrotask(() => {
          if (document.activeElement === document.body && prev.isConnected && !hasTopModal()) prev.focus();
        });
      }
    };
    if (!open) {
      const prev = prevTriggerRef.current;
      prevTriggerRef.current = null;
      restorePrev(prev);
      return;
    }
    if (!aside) return;
    const recordedTrigger = menuRef.current?.triggerRef.current ?? null;
    if (menuRef.current) menuRef.current.triggerRef.current = null;
    const activeBefore = document.activeElement as HTMLElement | null;
    const fallbackTrigger = aside.closest('.mist-app')?.querySelector<HTMLElement>('.mist-top-menu') ?? null;
    prevTriggerRef.current = (recordedTrigger?.isConnected ? recordedTrigger : null)
      ?? (activeBefore && activeBefore !== document.body && !aside.contains(activeBefore) ? activeBefore : fallbackTrigger);
    const focusFirst = () => {
      const first = sidebarFocusables(aside)[0];
      (first ?? aside).focus();
    };
    const inFloatingCopilot = (node: Node | null) => {
      const el = node instanceof Element ? node : node?.parentElement ?? null;
      return Boolean(el?.closest('.mist-ai-float, .mist-ai-capsule, .mist-guide-card, .mist-ui-agent-bar, .mist-ai-takeover-dock, .mist-toast'));
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.key === 'Process') return;
      if (e.defaultPrevented) return;
      if (organizationPanel.current?.contains(e.target as Node) || inFloatingCopilot(e.target as Node) || hasTopModal()) return;
      if (e.key === 'Escape') {
        if (hasVisibleTooltip() || hasVisibleFloatingDropdown()) return;
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = sidebarFocusables(aside);
      const first = items[0];
      const last = items.at(-1);
      if (!first) {
        e.preventDefault();
        aside.focus();
        return;
      }
      const current = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (current === first || current === aside || !aside.contains(current)) {
          e.preventDefault();
          last?.focus();
        }
      } else if (current === last || !aside.contains(current)) {
        e.preventDefault();
        first.focus();
      }
    };
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as Node | null;
      if (!target || aside.contains(target) || organizationPanel.current?.contains(target) || inFloatingCopilot(target) || hasTopModal()) return;
      focusFirst();
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    focusFirst();
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [open]);
  React.useLayoutEffect(() => () => {
    const prev = prevTriggerRef.current;
    prevTriggerRef.current = null;
    if (prev?.isConnected && !Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')).some(el => el !== asideRef.current && isOverlayNodeVisible(el))) {
      const current = document.activeElement;
      if (!current || current === document.body) prev.focus();
    }
  }, []);
  // 跨模块 AI 引导高亮 nav.<id> 前自动展开所属折叠分组，移动端同步打开侧栏抽屉。
  React.useEffect(() => {
    const onReveal = (event: Event) => {
      const target = (event as CustomEvent<{ target?: unknown }>).detail?.target;
      if (typeof target !== 'string' || !target.startsWith('nav.')) return;
      const navId = target.slice(4);
      if (!navId || navId === 'assistant' || navId === 'manual') return;
      if (navId === 'account') {
        if (typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 760px)').matches) {
          menu?.setOpen(true);
        }
        return;
      }
      const owner = sections.find(section => section.items.some(item => item.id === navId));
      if (!owner) return;
      setClosed(current => (current[owner.id] ? { ...current, [owner.id]: false } : current));
      if (typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 760px)').matches) {
        menu?.setOpen(true);
      }
    };
    window.addEventListener('mist:ai-guide-reveal', onReveal);
    return () => window.removeEventListener('mist:ai-guide-reveal', onReveal);
  }, [sections, menu]);
  return (
    <aside ref={asideRef} className="mist-side" id="mist-side" tabIndex={open ? -1 : undefined} data-menu-open={open || undefined}
      role={open ? 'dialog' : undefined} aria-modal={open ? true : undefined} aria-label={open ? uiText('主导航') : undefined}>
      <div className="mist-brand">
        {collapsed && !open ? (
          <button
            type="button"
            className="mist-brand-expand"
            aria-label={uiText('展开导航')}
            onClick={onToggleCollapsed}
            style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0, flex: '1 1 auto', overflow: 'hidden' }}
          >
            <MistMark /><MistWordmark />
          </button>
        ) : (
          <><MistMark /><MistWordmark /></>
        )}
        <button type="button" className="mist-side-toggle" aria-label={uiText("收起导航")} onClick={onToggleCollapsed}><Icon icon={PanelLeft} size="sm" /></button>
        <button type="button" className="mist-side-close" aria-label={uiText("关闭菜单")} onClick={close}><Icon icon={X} size="sm" /></button>
      </div>
      {workspace && <>
        <button ref={organizationButton} type="button" className="mist-ws" aria-label={[workspace.name, workspace.caption ? uiText(workspace.caption) : ''].filter(Boolean).join(" · ")} title={workspace.name} aria-expanded={workspace.disclosure ? !!workspace.expanded : undefined} aria-controls={workspace.disclosure ? 'mist-organization' : undefined} aria-haspopup={workspace.disclosure ? 'menu' : undefined} onKeyDown={event => { if (event.key === 'Escape' && workspace.expanded) { event.preventDefault(); dismissOrganization(); } else if (workspace.disclosure && ['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); if (!workspace.expanded) workspace.onClick?.(); } }} onClick={workspace.disclosure ? workspace.onClick : within(workspace.onClick)}>{workspace.lead ?? <span className="mist-ws-sym">{workspace.symbol}</span>}<div><b>{workspace.name}</b>{workspace.caption && <small>{uiText(workspace.caption)}</small>}</div><Icon icon={ChevronDown} size="sm" /></button>
        {organizationPopup && (portalTarget ? createPortal(organizationPopup, portalTarget) : organizationPopup)}
      </>}
      {onSearch && <button type="button" className="mist-side-search" aria-label={uiText("搜索或跳转")} onClick={within(onSearch)} title={uiText("搜索或跳转")}><Icon icon={Search} size="sm" /><span>{uiText("搜索或跳转")}</span><Kbd>⌘K</Kbd></button>}
      <nav className="mist-nav" aria-label={uiText("主导航")}>
        {sections.map(s => (
          <div key={s.id} className="mist-nav-group" data-closed={closed[s.id] || undefined}>
            <button type="button" className="mist-nav-head" aria-expanded={!closed[s.id]} onClick={() => setClosed(c => ({ ...c, [s.id]: !c[s.id] }))}>{uiText(s.label)}<Icon icon={ChevronDown} size="xs" /></button>
            <div className="mist-nav-items"><div>
              {s.items.map(it => {
                const guideAllowed = it.id !== 'assistant' && it.id !== 'manual';
                return (
                  <button
                    key={it.id}
                    type="button"
                    className="mist-nav-item"
                    aria-current={it.id === activeId ? 'page' : undefined}
                    aria-label={it.count ? `${uiText(it.label)} (${it.count})` : uiText(it.label)}
                    title={uiText(it.label)}
                    data-ai-guide={guideAllowed ? `nav.${it.id}` : undefined}
                    data-ai-guide-label={guideAllowed ? uiText(it.label) : undefined}
                    onMouseEnter={onPrefetch ? () => onPrefetch(it.id) : undefined}
                    onFocus={onPrefetch ? () => onPrefetch(it.id) : undefined}
                    onClick={() => { close(); onNavigate(it.id); }}
                  >
                    <Icon icon={it.icon} /><span>{uiText(it.label)}</span>{it.count ? <span className="mist-nav-count">{it.count}</span> : null}
                  </button>
                );
              })}
            </div></div>
          </div>
        ))}
      </nav>
      {assistant && <button type="button" className="mist-side-ai" data-activity={!!assistant.activityLabel || undefined}
        aria-label={assistant.activityLabel} title={assistant.activityLabel} onClick={within(assistant.onClick)}>
        <div className="mist-side-ai-t"><AIBadge /><span>{uiText(assistant.title)}</span></div><p>{uiText(assistant.text)}</p>
      </button>}
      <button type="button" className="mist-me" data-ai-guide="nav.account" data-ai-guide-label={uiText('个人设置与账号')} aria-current={activeId === 'account' ? 'page' : undefined} aria-label={[account.name, account.caption ? uiText(account.caption) : ''].filter(Boolean).join(' · ')} title={account.name} onClick={within(account.onClick)}><Avatar name={account.name} identityKey={account.identityKey} src={account.avatarUrl} /><div><b>{account.name}</b>{account.caption && <small>{uiText(account.caption)}</small>}</div><Icon icon={ChevronRight} size="sm" /></button>
    </aside>
  );
}

/* ───────────── Topbar ───────────── */
export type Crumb = { label: React.ReactNode; preserveLabel?: boolean; onClick?: () => void; mono?: boolean; hideOnMobile?: boolean };
function localizedBackLabel(label: string): string {
  if (label.startsWith('返回') && label.length > 2) {
    const target = label.slice(2).trim();
    if (target) return ui`返回${uiText(target)}`;
  }
  return uiText(label);
}
export function MistTopbar({ crumbs, scrolled, sync, theme, onToggleTheme, onSearch, notifications, onAsk, extra, onBack, backLabel = '返回' }: {
  crumbs: Crumb[]; scrolled?: boolean; sync?: { state?: 'ok' | 'syncing' | 'offline'; text: string; /** 有外壳提示被收起时，点同步状态重新展开 */ onClick?: () => void; expanded?: boolean };
  theme?: ThemeMode; onToggleTheme?: () => void; onSearch?: () => void; notifications?: { unread: boolean; onClick: () => void }; onAsk?: () => void; extra?: React.ReactNode;
  /** 二级页（详情、新建）返回上一页。手机端和独立窗口（PWA）没有浏览器返回键，顶栏常驻返回按钮。 */
  onBack?: () => void; backLabel?: string;
}) {
  const menu = React.useContext(MobileNavCtx);
  const resolvedBackLabel = onBack ? localizedBackLabel(backLabel) : undefined;
  return (
    <header className="mist-topbar" data-scrolled={scrolled || undefined} data-has-back={onBack ? true : undefined}>
      {menu && <button type="button" className="mist-top-menu" aria-label={uiText("打开菜单")} title={uiText("菜单")} aria-controls="mist-side" aria-expanded={menu.open} onClick={e => menu.setOpen(true, e.currentTarget)}><Icon icon={Menu} /></button>}
      {onBack && <button type="button" className="mist-top-back" aria-label={resolvedBackLabel} title={resolvedBackLabel} onClick={onBack}><Icon icon={ArrowLeft} /></button>}
      <nav className="mist-crumbs" aria-label={uiText('当前位置')}>
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1;
          const preserve = Boolean(c.preserveLabel || c.mono);
          const renderedLabel = preserve ? c.label : uiText(c.label);
          const content = c.mono ? <span className="mist-mono">{renderedLabel}</span> : renderedLabel;
          const crumbTitle = typeof c.label === 'string' ? (preserve ? c.label : uiText(c.label)) : plainText(c.label) || undefined;
          return <React.Fragment key={i}>
            {i > 0 && <span className="mist-crumb-sep" aria-hidden="true" data-hide-sm={crumbs[i - 1].hideOnMobile || undefined}><Icon icon={ChevronRight} size="xs" /></span>}
            {last ? <b aria-current="page" data-hide-sm={c.hideOnMobile || undefined} title={crumbTitle}>{content}</b> : c.onClick ? <button type="button" onClick={c.onClick} data-hide-sm={c.hideOnMobile || undefined} title={crumbTitle}>{content}</button> : <span data-hide-sm={c.hideOnMobile || undefined} title={crumbTitle}>{content}</span>}
          </React.Fragment>;
        })}
      </nav>
      <div className="mist-top-actions">
        {sync && (sync.onClick ? <button type="button" className="mist-sync" data-state={sync.state && sync.state !== 'ok' ? sync.state : undefined} aria-expanded={sync.expanded} aria-live="polite" onClick={sync.onClick}><i aria-hidden="true" />{uiText(sync.text)}</button> : <span className="mist-sync" data-state={sync.state && sync.state !== 'ok' ? sync.state : undefined} role="status" aria-live="polite"><i aria-hidden="true" />{uiText(sync.text)}</span>)}
        {extra}
        {onSearch && <IconButton icon={Search} label="搜索" onClick={onSearch} />}
        {notifications && <IconButton icon={Bell} label="通知" dot={notifications.unread} data-ai-guide="nav.notifications" data-ai-guide-label={uiText('通知中心')} onClick={notifications.onClick} />}
        {onToggleTheme && <IconButton icon={theme === 'dark' ? Sun : Moon} label={theme === 'dark' ? '切换浅色' : '切换深色'} data-topbar-theme="" onClick={onToggleTheme} />}
        {onAsk && <button type="button" className="mist-ask" aria-label={uiText("问小竹")} onClick={onAsk}><AIBadge /><span>{uiText("问小竹")}</span></button>}
      </div>
    </header>
  );
}

/* ───────────── AppShell ───────────── */
/**
 * 整站外壳：侧栏 + 圆角画布（顶栏 + 滚动区）。
 * children 放 <MistPage>。scrollKey 变化时滚动回顶部（切换页面时传 view id）。
 */
/**
 * notices：外壳级状态（读取失败、待核对请求、公司管理模式等）。浮在顶栏下方、盖住内容顶端，不进入页面流，
 * 出现或消失时页面标题与模块不移动。页面内与具体对象相关的提示仍由页面自己放。
 */
export function MistAppShell({ sidebar, topbar, collapsed, children, scrollKey, notices, onCloseNotices }: { sidebar: React.ReactNode; topbar: (scrolled: boolean) => React.ReactNode; collapsed?: boolean; children: React.ReactNode; scrollKey?: string; notices?: React.ReactNode; onCloseNotices?: () => void }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [footerTarget, setFooterTarget] = React.useState<HTMLDivElement | null>(null);
  const [footerHeight, setFooterHeight] = React.useState(0);
  React.useLayoutEffect(() => {
    if (!footerTarget) return;
    const measure = () => setFooterHeight(Math.ceil(footerTarget.getBoundingClientRect().height));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure); observer.observe(footerTarget);
    return () => observer.disconnect();
  }, [footerTarget]);
  const [scrolled, setScrolled] = React.useState(false);
  React.useEffect(() => { ref.current?.scrollTo?.({ top: 0 }); if (typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 760px)').matches) window.scrollTo?.({ top: 0 }); setScrolled(false); }, [scrollKey]);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const menuTriggerRef = React.useRef<HTMLElement | null>(null);
  const setMenu = React.useCallback((next: boolean, trigger?: HTMLElement | null) => {
    if (next && trigger !== undefined) menuTriggerRef.current = trigger;
    setMenuOpen(next);
  }, []);
  const menu = React.useMemo(() => ({ open: menuOpen, setOpen: setMenu, triggerRef: menuTriggerRef }), [menuOpen, setMenu]);
  React.useEffect(() => { setMenuOpen(false); }, [scrollKey]);
  // 手机端由文档本身滚动（.mist-scroll 不再是滚动容器），顶栏分隔线按窗口滚动判断。
  React.useEffect(() => {
    const mobile = () => typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 760px)').matches;
    const h = () => { if (mobile()) setScrolled(window.scrollY > 4); };
    window.addEventListener('scroll', h, { passive: true });
    return () => window.removeEventListener('scroll', h);
  }, []);
  // 手机：从屏幕左边缘向右滑打开导航，在打开的导航上向左滑关闭；存在其他模态框时忽略手势。
  const swipe = React.useRef<{ x: number; y: number; edge: boolean } | null>(null);
  const hasBlockingModal = () => Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')).some(el => el.id !== 'mist-side' && isOverlayNodeVisible(el));
  const onTouchStart = (e: React.TouchEvent) => {
    if (hasBlockingModal()) { swipe.current = null; return; }
    const t = e.touches[0];
    swipe.current = t ? { x: t.clientX, y: t.clientY, edge: t.clientX <= 24 } : null;
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const start = swipe.current, t = e.changedTouches[0]; swipe.current = null;
    if (!start || !t || hasBlockingModal() || typeof window.matchMedia !== 'function' || !window.matchMedia('(max-width: 760px)').matches) return;
    const dx = t.clientX - start.x, dy = Math.abs(t.clientY - start.y);
    if (dy > Math.abs(dx)) return;
    if (!menuOpen && start.edge && dx > 60) setMenuOpen(true);
    else if (menuOpen && dx < -60) setMenuOpen(false);
  };
  return (
    <MobileNavCtx.Provider value={menu}>
      <FormFooterTargetContext.Provider value={footerTarget}>
      <div className="mist-app" data-collapsed={collapsed || undefined} data-menu-open={menuOpen || undefined} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        <a
          className="mist-skip-link"
          href="#mist-main-content"
          inert={menuOpen}
          aria-hidden={menuOpen || undefined}
          onClick={e => {
            e.preventDefault();
            document.getElementById('mist-main-content')?.focus();
          }}
        >{uiText('跳到主内容')}</a>
        {sidebar}
        <main id="mist-main-content" tabIndex={-1} className="mist-canvas" inert={menuOpen} aria-hidden={menuOpen || undefined} style={{ '--mist-form-footer-height': `${footerHeight}px` } as React.CSSProperties}>
          {topbar(scrolled)}
          {notices && <div className="mist-shell-notices" role="region" aria-label={uiText("系统状态")}>{React.Children.toArray(notices).map((notice, i) => <div key={i} className="mist-shell-notice">{notice}{i === 0 && onCloseNotices && <IconButton className="mist-shell-notices-close" icon={X} size="sm" label="收起" onClick={onCloseNotices} />}</div>)}</div>}
          <div className="mist-scroll" ref={ref} onScroll={e => setScrolled((e.target as HTMLDivElement).scrollTop > 4)}>{uiText(children)}</div>
          <div className="mist-form-dock" ref={setFooterTarget} />
        </main>
      </div>
      </FormFooterTargetContext.Provider>
    </MobileNavCtx.Provider>
  );
}

/** 页面容器：最大宽 1240，入场动画。width='narrow' 用于表单/设置，'wide' 用于看板。 */
export function MistPage({ children, width }: { children: React.ReactNode; width?: 'narrow' | 'wide' }) {
  return <FormFooterWidthContext.Provider value={width}><div className="mist-page" data-width={width}>{uiText(children)}</div></FormFooterWidthContext.Provider>;
}

/** 页头：eyebrow（所属分组）+ 标题 + 一句话说明 + 右侧操作（最多 1 个 primary）。 */
export function PageHeader({ eyebrow, preserveEyebrow, title, preserveTitle, description, preserveDescription, actions, variant }: { eyebrow?: React.ReactNode; preserveEyebrow?: boolean; title: React.ReactNode; preserveTitle?: boolean; description?: React.ReactNode; preserveDescription?: boolean; actions?: React.ReactNode; variant?: 'greeting' }) {
  return (
    <section className="mist-page-head" data-variant={variant}>
      <div className="mist-page-head-lead">{eyebrow && <span className="mist-eyebrow">{preserveEyebrow ? eyebrow : uiText(eyebrow)}</span>}<h1 className="mist-h1">{preserveTitle ? title : uiText(title)}</h1>{description && <p className="mist-sub">{preserveDescription ? description : uiText(description)}</p>}</div>
      {actions && <div className="mist-page-head-acts">{actions}</div>}
    </section>
  );
}
export function BackLink({ children, onClick, onTopbarBack, guideKey }: { children: React.ReactNode; onClick: () => void; onTopbarBack?:()=>void; guideKey?: string }) {
  const register=React.useContext(PageBackRegistrationContext),action=React.useRef(onTopbarBack),ownsTopbar=!!onTopbarBack;
  React.useLayoutEffect(()=>{action.current=onTopbarBack;},[onTopbarBack]);
  const invoke=React.useCallback(()=>action.current?.(),[]);
  React.useLayoutEffect(()=>ownsTopbar?register?.(invoke):undefined,[register,invoke,ownsTopbar]);
  return <button type="button" className="mist-back" data-ai-guide={guideKey ?? 'page.back'} onClick={onClick}><Icon icon={ArrowLeft} size="sm" />{uiText(children)}</button>;
}
export function Toolbar({ children, right }: { children?: React.ReactNode; right?: React.ReactNode }) {
  return <div className="mist-toolbar">{uiText(children)}{right && <div className="mist-toolbar-right">{right}</div>}</div>;
}

/** 启动画面（应用首次加载）。 */
export function MistSplash({ visible }: { visible: boolean }) {
  const [gone, setGone] = React.useState(false);
  React.useEffect(() => { if (!visible) { const t = window.setTimeout(() => setGone(true), 700); return () => window.clearTimeout(t); } }, [visible]);
  if (gone) return null;
  return <div className="mist-splash" data-out={!visible || undefined}><div className="mist-splash-id"><MistMark /><MistWordmark /></div></div>;
}
