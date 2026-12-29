import React from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, type LucideIcon } from 'lucide-react';
import { uiText } from '../../services/interfaceLanguage';
import { Icon } from './primitives';
import { useMistPortalTarget } from './shell';

type SelectProps = React.SelectHTMLAttributes<HTMLSelectElement> & {
  icon?: LucideIcon;
  options: Array<string | { value: string; label: string; preserveLabel?: boolean }>;
  placeholder?: string;
};

function isSelectDisabledByFieldset(el: HTMLSelectElement | null): boolean {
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

/** Keep the real select for form semantics while presenting its options in Mist. */
export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(function Select({ icon, options, placeholder, disabled, onPointerDown, onPointerMove, onPointerCancel, onMouseDown, onClick, onKeyDown, onChange, ...rest }, forwardedRef) {
  const trigger = React.useRef<HTMLSelectElement>(null), menu = React.useRef<HTMLDivElement>(null);
  const pointerStartRef = React.useRef<{ x: number; y: number; pointerType: string; moved: boolean } | null>(null);
  const setTrigger = React.useCallback((node: HTMLSelectElement | null) => {
    trigger.current = node;
    if (typeof forwardedRef === 'function') forwardedRef(node);
    else if (forwardedRef) forwardedRef.current = node;
  }, [forwardedRef]);
  const portal = useMistPortalTarget(), generatedId = React.useId();
  const selectId = rest.id ?? `${generatedId}-select`, menuId = `${generatedId}-list`;
  const [open, setOpen] = React.useState(false), [active, setActive] = React.useState(0);
  const [position, setPosition] = React.useState<React.CSSProperties>({ left: 0, top: 0 });
  const search = React.useRef(''), searchTimer = React.useRef<number | undefined>(undefined);
  const items = [...(placeholder ? [{ value: '', label: uiText(placeholder) }] : []), ...options.map(option => typeof option === 'string' ? { value: option, label: uiText(option) } : { value: option.value, label: option.preserveLabel ? option.label : uiText(option.label) })];
  const [uncontrolledValue, setUncontrolledValue] = React.useState(() => String(rest.defaultValue ?? items[0]?.value ?? ''));
  const currentValue = rest.value !== undefined ? String(rest.value) : uncontrolledValue;
  const selectedItem = items.find(item => item.value === currentValue) ?? items[0];
  const isPlaceholder = Boolean(placeholder && selectedItem?.value === '');
  const isEffectivelyDisabled = () => Boolean(disabled || isSelectDisabledByFieldset(trigger.current));
  const close = (restore = true) => { setOpen(false); search.current = ''; if (restore && !isEffectivelyDisabled()) trigger.current?.focus(); };
  const show = () => { if (isEffectivelyDisabled() || !items.length) return; setActive(Math.max(0, trigger.current?.selectedIndex ?? 0)); setOpen(true); };
  const move = (index: number) => { setActive(index); const item = menu.current?.querySelectorAll<HTMLButtonElement>('[role="option"]')[index]; item?.focus(); item?.scrollIntoView?.({ block: 'nearest' }); };
  const choose = (index: number) => {
    if (isEffectivelyDisabled()) { close(false); return; }
    const select = trigger.current, value = items[index]?.value;
    if (!select || value === undefined) return;
    if (rest.value === undefined) setUncontrolledValue(value);
    if (select.value !== value || currentValue !== value) {
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    close();
  };
  const activeRef = React.useRef(active);
  React.useLayoutEffect(() => {
    activeRef.current = active;
  }, [active]);
  const wasOpenRef = React.useRef(false);
  const safeActive = items.length ? Math.min(Math.max(active, 0), items.length - 1) : 0;
  React.useEffect(() => () => window.clearTimeout(searchTimer.current), []);
  React.useEffect(() => { if (disabled || isSelectDisabledByFieldset(trigger.current)) setOpen(false); }, [disabled]);
  React.useEffect(() => {
    if (!open) return;
    const fieldset = trigger.current?.closest('fieldset');
    if (!fieldset || typeof MutationObserver === 'undefined') return;
    if (isSelectDisabledByFieldset(trigger.current)) { setOpen(false); return; }
    const observer = new MutationObserver(() => {
      if (isSelectDisabledByFieldset(trigger.current)) setOpen(false);
    });
    let cur: HTMLElement | null = trigger.current?.parentElement ?? null;
    while (cur) {
      if (cur.tagName === 'FIELDSET') observer.observe(cur, { attributes: true, attributeFilter: ['disabled'] });
      cur = cur.parentElement;
    }
    return () => observer.disconnect();
  }, [open]);
  React.useEffect(() => {
    if (!open || items.length) return;
    const restore = Boolean(
      menu.current?.contains(document.activeElement)
      || (wasOpenRef.current && (!document.activeElement || document.activeElement === document.body)),
    );
    setActive(0);
    close(restore);
  }, [open, items.length]);
  React.useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = (trigger.current?.closest('.mist-input') ?? trigger.current)?.getBoundingClientRect(); if (!anchor) return;
      const width = Math.min(anchor.width, Math.max(0, window.innerWidth - 16));
      const height = menu.current?.getBoundingClientRect().height ?? 0, below = anchor.bottom + 6;
      const viewportHeightUnit = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('height', '100dvh') ? '100dvh' : '100vh';
      setPosition({ left: Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8)), top: below + height <= window.innerHeight - 8 ? below : Math.max(8, anchor.top - height - 6), width, minWidth: 0, maxHeight: `min(360px, calc(${viewportHeightUnit} - 16px))`, overflowY: 'auto' });
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && menu.current?.contains(e.target)) return;
      place();
    };
    place(); window.addEventListener('resize', place); window.addEventListener('scroll', onScroll, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', onScroll, true); };
  }, [open, portal, items.length]);
  React.useLayoutEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    const buttons = menu.current?.querySelectorAll<HTMLButtonElement>('[role="option"]');
    if (!buttons?.length) return;
    const clamped = Math.min(Math.max(activeRef.current, 0), buttons.length - 1);
    if (clamped !== activeRef.current) setActive(clamped);
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      buttons[clamped]?.focus();
    } else if (menu.current && !menu.current.contains(document.activeElement)) {
      buttons[clamped]?.focus();
    }
  }, [open, portal, items.length]);
  React.useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (typeof event.button === 'number' && event.button !== 0) return;
      if (!trigger.current?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) close(false);
    };
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Node | null;
      if (!target || trigger.current?.contains(target) || menu.current?.contains(target)) return;
      const modal = target instanceof Element ? target.closest('[role="dialog"][aria-modal="true"]') : null;
      if (modal && (!trigger.current || !modal.contains(trigger.current))) close(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [open]);
  const navigate = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key === 'Process') return;
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (safeActive + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      if (items.length) move(next);
    } else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    else if (event.key === 'Tab') {
      const scope = trigger.current?.closest<HTMLElement>('[role="dialog"]') ?? document.body;
      const focusable = Array.from(scope.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]')).filter(element => {
        if (element.tabIndex < 0 || element.closest('[hidden], [inert]') || menu.current?.contains(element)) return false;
        for (let parent: HTMLElement | null = element; parent && parent !== scope.parentElement; parent = parent.parentElement) { const style = window.getComputedStyle(parent); if (style.display === 'none' || style.visibility === 'hidden') return false; }
        return true;
      }).sort((a, b) => a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
      const index = trigger.current ? focusable.indexOf(trigger.current) : -1;
      const next = focusable[index + (event.shiftKey ? -1 : 1)] ?? (scope !== document.body ? event.shiftKey ? focusable.at(-1) : focusable[0] : undefined);
      if (next) { event.preventDefault(); close(false); next.focus(); } else close();
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && event.key !== ' ') {
      search.current += event.key.toLocaleLowerCase(); window.clearTimeout(searchTimer.current); searchTimer.current = window.setTimeout(() => { search.current = ''; }, 700);
      const index = items.findIndex(item => item.label.toLocaleLowerCase().startsWith(search.current)); if (index >= 0) { event.preventDefault(); move(index); }
    }
  };
  return <span className="mist-input mist-select-field" data-disabled={disabled || undefined}>
    {icon && <Icon icon={icon} size="sm" />}
    <span className="mist-select-value" data-placeholder={isPlaceholder || undefined} aria-hidden="true">{selectedItem?.label ?? ''}</span>
    <select {...rest} className="mist-select-native" id={selectId} ref={setTrigger} disabled={disabled} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? menuId : undefined}
      onChange={event => { if (rest.value === undefined) setUncontrolledValue(event.target.value); onChange?.(event); }}
      onPointerDown={event => {
        onPointerDown?.(event);
        if (event.defaultPrevented || isEffectivelyDisabled() || event.button !== 0) return;
        pointerStartRef.current = { x: event.clientX, y: event.clientY, pointerType: event.pointerType || 'mouse', moved: false };
        if (event.pointerType !== 'touch') {
          event.preventDefault();
          trigger.current?.focus();
          open ? close() : show();
        }
      }}
      onPointerMove={event => {
        onPointerMove?.(event);
        const start = pointerStartRef.current;
        if (start && !start.moved && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) {
          start.moved = true;
        }
      }}
      onPointerCancel={event => {
        onPointerCancel?.(event);
        pointerStartRef.current = null;
      }}
      onMouseDown={event => { onMouseDown?.(event); if (!event.defaultPrevented) event.preventDefault(); }}
      onClick={event => {
        onClick?.(event);
        const start = pointerStartRef.current;
        pointerStartRef.current = null;
        event.preventDefault();
        if (isEffectivelyDisabled() || start?.moved) return;
        if (start?.pointerType === 'touch') {
          trigger.current?.focus();
          open ? close() : show();
        } else if (event.detail === 0) {
          open ? close() : show();
        }
      }}
      onKeyDown={event => { onKeyDown?.(event); if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key === 'Process') return; if (!event.defaultPrevented && !isEffectivelyDisabled() && ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) { event.preventDefault(); show(); } }}>
      {items.map((item, index) => <option key={`${item.value}:${index}`} value={item.value}>{item.label}</option>)}
    </select>
    <Icon icon={ChevronDown} size="xs" />
    {open && createPortal(<div ref={menu} id={menuId} className="mist-menu mist-select-menu" role="listbox" aria-labelledby={selectId} style={position}
      data-mist-owner={trigger.current?.closest('[role="dialog"]')?.id || undefined} onKeyDown={navigate}>
      {items.map((item, index) => <button type="button" role="option" key={`${item.value}:${index}`} tabIndex={index === safeActive ? 0 : -1} aria-selected={currentValue === item.value} onFocus={() => setActive(index)} onMouseEnter={() => setActive(index)} onClick={() => choose(index)}>{item.label}</button>)}
    </div>, portal ?? document.body)}
  </span>;
});
