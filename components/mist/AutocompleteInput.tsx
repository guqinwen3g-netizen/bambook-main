import React from 'react';
import { createPortal } from 'react-dom';
import type { LucideIcon } from 'lucide-react';
import { uiText } from '../../services/interfaceLanguage';
import { Icon } from './primitives';
import { useMistPortalTarget } from './shell';
import { cx } from './types';

type Props = React.InputHTMLAttributes<HTMLInputElement> & { list: string; icon?: LucideIcon; suffix?: React.ReactNode };

/** Existing datalist data, rendered in the same themed popup as other choices. */
export const AutocompleteInput = React.forwardRef<HTMLInputElement, Props>(function AutocompleteInput({ list, icon, suffix, className, disabled, readOnly, onFocus, onBlur, onChange, onKeyDown, onCompositionStart, onCompositionEnd, ...rest }, forwardedRef) {
  const input = React.useRef<HTMLInputElement>(null), menu = React.useRef<HTMLDivElement>(null), activeOption = React.useRef<HTMLButtonElement>(null), portal = useMistPortalTarget();
  const composingRef = React.useRef(false), compositionEndAtRef = React.useRef<number | null>(null);
  const generated = React.useId(), inputId = rest.id ?? `${generated}-input`, menuId = `${generated}-list`;
  const [open, setOpen] = React.useState(false), [query, setQuery] = React.useState(''), [active, setActive] = React.useState(-1);
  const [position, setPosition] = React.useState<React.CSSProperties>({ left: 0, top: 0 });
  const [datalistVersion, setDatalistVersion] = React.useState(0);
  const setInput = React.useCallback((node: HTMLInputElement | null) => { input.current = node; if (typeof forwardedRef === 'function') forwardedRef(node); else if (forwardedRef) forwardedRef.current = node; }, [forwardedRef]);
  const readDatalistOptions = React.useCallback(() => {
    if (typeof document === 'undefined' || !list) return [] as Array<{ value: string; label: string }>;
    const dl = document.getElementById(list) as HTMLDataListElement | null;
    return Array.from(dl?.options ?? [])
      .filter(option => !option.disabled)
      .map(option => ({ value: option.value, label: option.label || option.textContent || option.value }))
      .filter(item => Boolean(item.value));
  }, [list]);
  React.useEffect(() => {
    if (typeof document === 'undefined' || !list) return;
    // 兼容同级 <datalist> 写在 <AutocompleteInput> 之后：首次挂载后触发一次同步，确保首屏即挂上 data-ai-guide-options
    setDatalistVersion(v => v + 1);
    if (typeof MutationObserver === 'undefined') return;
    const target = document.getElementById(list);
    let observer: MutationObserver | null = null;
    let rafId: number | null = null;
    let timerId: number | null = null;
    let checks = 0;
    let disposed = false;
    const MAX_BODY_CHECKS = 30;
    const cancelScheduled = () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      rafId = null;
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };
    const observeDatalist = (node: HTMLElement) => {
      observer?.disconnect();
      observer = new MutationObserver(() => setDatalistVersion(v => v + 1));
      observer.observe(node, { childList: true, subtree: true, attributes: true, characterData: true });
    };
    if (target) {
      observeDatalist(target);
    } else if (open && document.body) {
      const checkForDatalist = () => {
        rafId = null;
        timerId = null;
        if (disposed) return;
        checks += 1;
        const mounted = document.getElementById(list);
        if (mounted) {
          setDatalistVersion(v => v + 1);
          observeDatalist(mounted);
          return;
        }
        if (checks >= MAX_BODY_CHECKS) {
          observer?.disconnect();
          observer = null;
        }
      };
      observer = new MutationObserver(() => {
        if (disposed || rafId !== null || timerId !== null) return;
        if (typeof requestAnimationFrame === 'function') rafId = requestAnimationFrame(checkForDatalist);
        else timerId = window.setTimeout(checkForDatalist, 16);
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }
    return () => {
      disposed = true;
      cancelScheduled();
      observer?.disconnect();
      observer = null;
    };
  }, [list, open]);
  void datalistVersion;
  const allOptions = readDatalistOptions();
  const values = allOptions.filter(item => `${item.value} ${item.label}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const aiGuideOptions = (() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of allOptions) {
      if (out.length >= 60) break;
      const text = item.label.replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const clipped = text.length > 48 ? `${text.slice(0, 47)}…` : text;
      if (seen.has(clipped)) continue;
      seen.add(clipped);
      out.push(clipped);
    }
    return out.length ? JSON.stringify(out) : undefined;
  })();
  const isFieldsetDisabled = () => {
    const el = input.current;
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
  };
  const isEffectivelyDisabled = () => Boolean(disabled || readOnly || isFieldsetDisabled());
  const visible = open && !disabled && !readOnly && !isFieldsetDisabled() && values.length > 0;
  const safeActive = active >= 0 && active < values.length ? active : -1;
  const activeValue = safeActive >= 0 ? values[safeActive]?.value : undefined;
  const choose = (index: number) => {
    if (isEffectivelyDisabled()) { setOpen(false); setActive(-1); return; }
    const node = input.current, value = values[index]?.value; if (!node || value === undefined) return;
    if (node.value !== value) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(node, value); node.dispatchEvent(new Event('input', { bubbles: true })); }
    setQuery(value); setOpen(false); setActive(-1); node.focus();
  };
  React.useEffect(() => {
    if (!open) return;
    const node = input.current;
    if (!node) return;
    if (disabled || readOnly || isFieldsetDisabled()) { setOpen(false); setActive(-1); return; }
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      if (isFieldsetDisabled()) { setOpen(false); setActive(-1); }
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
  }, [open, disabled, readOnly]);
  React.useLayoutEffect(() => {
    if (!visible) return;
    const place = () => {
      const anchor = input.current?.closest('.mist-input')?.getBoundingClientRect(); if (!anchor) return;
      const vpWidth = window.visualViewport?.width ?? window.innerWidth;
      const vpHeight = window.visualViewport?.height ?? window.innerHeight;
      const vpTop = window.visualViewport?.offsetTop ?? 0;
      const width = Math.min(anchor.width, Math.max(0, vpWidth - 16));
      const below = anchor.bottom + 6;
      const spaceBelow = vpTop + vpHeight - 8 - below;
      const spaceAbove = anchor.top - 6 - (vpTop + 8);
      const rawHeight = menu.current?.getBoundingClientRect().height ?? 0;
      const placeBelow = below + rawHeight <= vpTop + vpHeight - 8 || spaceBelow >= spaceAbove;
      const availHeight = Math.max(120, placeBelow ? spaceBelow : spaceAbove);
      const clampedHeight = Math.min(rawHeight, availHeight);
      setPosition({
        left: Math.max(8, Math.min(anchor.left, vpWidth - width - 8)),
        top: placeBelow ? below : Math.max(vpTop + 8, anchor.top - clampedHeight - 6),
        width,
        minWidth: 0,
        maxHeight: `min(360px, ${Math.round(availHeight)}px, calc(100dvh - 16px))`,
        overflowY: 'auto',
      });
    };
    const onScroll = (event: Event) => { if (event.target === menu.current) return; place(); };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    window.visualViewport?.addEventListener('resize', place);
    window.visualViewport?.addEventListener('scroll', place);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
      window.visualViewport?.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('scroll', place);
    };
  }, [visible, portal, values.length]);
  React.useEffect(() => {
    if (!visible || safeActive < 0) return;
    activeOption.current?.scrollIntoView?.({ block: 'nearest' });
  }, [visible, safeActive, activeValue]);
  React.useEffect(() => {
    if (!visible) return;
    const outside = (event: PointerEvent) => { if (!input.current?.closest('.mist-input')?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside); return () => document.removeEventListener('pointerdown', outside);
  }, [visible]);
  const labelEl = visible && typeof document !== 'undefined'
    ? (document.querySelector(`label[for="${typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(inputId) : inputId.replace(/["\\]/g, '\\$&')}"]`)
      ?? input.current?.labels?.[0]
      ?? null)
    : null;
  const listboxLabelledBy = rest['aria-labelledby'] || labelEl?.id || undefined;
  const labelText = labelEl?.querySelector('.mist-field-label')?.textContent?.trim() || labelEl?.textContent?.trim() || undefined;
  const listboxLabel = listboxLabelledBy
    ? undefined
    : (rest['aria-label'] || labelText || (typeof rest.placeholder === 'string' && rest.placeholder.trim()) || uiText('建议'));
  const restRecord = rest as Record<string, unknown>;
  const isStrict = restRecord['data-strict'] === 'true'
    || restRecord['data-strict'] === true
    || restRecord['data-ai-strict'] === 'true'
    || restRecord['data-ai-strict'] === true;
  const freeTextAttr = isStrict
    ? undefined
    : (restRecord['data-ai-free-text'] !== undefined ? restRecord['data-ai-free-text'] as string : 'true');
  return <span className={cx('mist-input', className)} data-disabled={disabled || undefined}>
    {icon && <Icon icon={icon} size="sm" />}
    <input {...rest} id={inputId} ref={setInput} disabled={disabled} readOnly={readOnly} autoComplete={rest.autoComplete ?? 'off'} role="combobox" aria-autocomplete="list" aria-expanded={visible} aria-controls={visible ? menuId : undefined} aria-activedescendant={visible && safeActive >= 0 ? `${menuId}-${safeActive}` : undefined} data-ai-guide-options={aiGuideOptions} data-ai-free-text={freeTextAttr}
      onFocus={event => { onFocus?.(event); if (!isEffectivelyDisabled()) { setDatalistVersion(v => v + 1); setQuery(event.currentTarget.value); setOpen(true); setActive(-1); } }}
      onBlur={event => { composingRef.current = false; onBlur?.(event); if (!menu.current?.contains(event.relatedTarget as Node | null)) setOpen(false); }}
      onCompositionStart={event => { composingRef.current = true; onCompositionStart?.(event); }}
      onCompositionEnd={event => { composingRef.current = false; compositionEndAtRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now(); onCompositionEnd?.(event); }}
      onChange={event => { onChange?.(event); setQuery(event.currentTarget.value); if (!isEffectivelyDisabled()) { setOpen(true); setActive(-1); } }}
      onKeyDown={event => {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const afterComposition = compositionEndAtRef.current !== null && now - compositionEndAtRef.current >= 0 && now - compositionEndAtRef.current < 120;
        if (event.nativeEvent.isComposing || event.keyCode === 229 || event.nativeEvent.keyCode === 229 || event.key === 'Process' || composingRef.current || (event.key === 'Enter' && afterComposition)) return;
        onKeyDown?.(event); if (event.defaultPrevented || !visible) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setActive(index => { const current = index >= 0 && index < values.length ? index : -1; return event.key === 'ArrowDown' ? Math.min(values.length - 1, current + 1) : current < 0 ? values.length - 1 : Math.max(0, current - 1); }); }
        else if (event.key === 'Enter' && safeActive >= 0) { event.preventDefault(); choose(safeActive); }
        else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); }
        else if (event.key === 'Tab') setOpen(false);
      }} />
    {suffix && <span className="mist-input-suffix">{suffix}</span>}
    {visible && createPortal(<div ref={menu} id={menuId} className="mist-menu mist-autocomplete-menu" role="listbox" aria-labelledby={listboxLabelledBy} aria-label={listboxLabel} style={position} data-mist-owner={input.current?.closest('[role="dialog"]')?.id || undefined} onMouseDown={event => event.preventDefault()}>
      {values.map((item, index) => <button key={`${item.value}:${index}`} ref={index === safeActive ? activeOption : undefined} type="button" id={`${menuId}-${index}`} role="option" data-value={item.value} tabIndex={-1} aria-selected={index === safeActive} onPointerDown={event => event.preventDefault()} onMouseDown={event => event.preventDefault()} onMouseEnter={() => setActive(index)} onClick={() => choose(index)}><span>{item.label}</span>{item.label !== item.value && <small>{item.value}</small>}</button>)}
    </div>, portal ?? document.body)}
  </span>;
});
