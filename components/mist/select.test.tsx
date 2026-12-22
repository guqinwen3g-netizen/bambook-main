// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { Dialog, Field, MistRoot, Select } from './index';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../services/interfaceLanguage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const cleanups: Array<() => void> = [];
function render(node: React.ReactNode) {
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  act(() => root.render(node)); cleanups.push(() => { act(() => root.unmount()); host.remove(); });
  return host;
}
function key(target: EventTarget, value: string, shiftKey = false) { act(() => target.dispatchEvent(new KeyboardEvent('keydown', { key: value, shiftKey, bubbles: true, cancelable: true }))); }
function pointer(target: Element) { act(() => target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }))); }
afterEach(() => { cleanups.splice(0).reverse().forEach(clean => clean()); document.body.replaceChildren(); vi.restoreAllMocks(); });

it('opens a themed option list and updates the existing select change contract', () => {
  const changed = vi.fn();
  function Example() {
    const [value, setValue] = React.useState('a');
    return <MistRoot theme="dark"><Field label="币种"><Select aria-label="币种" value={value} options={[{ value: 'a', label: '人民币' }, { value: 'b', label: '美元' }]} onChange={event => { changed(event.target.value); setValue(event.target.value); }} /></Field></MistRoot>;
  }
  const host = render(<Example />), select = host.querySelector('select')!;
  pointer(select);
  const list = host.querySelector<HTMLElement>('[role="listbox"]')!;
  expect(list.closest('.mist-root')?.getAttribute('data-theme')).toBe('dark');
  expect(select.getAttribute('aria-expanded')).toBe('true');
  const options = list.querySelectorAll<HTMLElement>('[role="option"]');
  act(() => options[1].click());
  expect(changed).toHaveBeenCalledExactlyOnceWith('b');
  expect(select.value).toBe('b');
  expect(host.querySelector('[role="listbox"]')).toBeNull();
  expect(document.activeElement).toBe(select);
});

it('keeps Escape inside the menu and Tab moves to the next field in a dialog', () => {
  const close = vi.fn();
  const host = render(<MistRoot><Dialog open onClose={close} title="筛选"><Select aria-label="状态" value="a" options={['a', 'b']} onChange={() => {}} /><input aria-label="下一字段" /></Dialog></MistRoot>);
  const select = host.querySelector('select')!;
  key(select, 'ArrowDown');
  expect(document.activeElement?.getAttribute('role')).toBe('option');
  key(document.activeElement!, 'Escape');
  expect(close).not.toHaveBeenCalled(); expect(document.activeElement).toBe(select);
  key(select, 'ArrowDown'); key(document.activeElement!, 'Tab');
  expect(document.activeElement).toBe(host.querySelector('[aria-label="下一字段"]'));
  expect(host.querySelector('[role="listbox"]')).toBeNull();
});

it('does not open a disabled select and preserves native form validation', () => {
  const host = render(<MistRoot><form><Select aria-label="选择" disabled required placeholder="请选择" options={['a']} /></form></MistRoot>);
  const select = host.querySelector('select')!;
  pointer(select); expect(host.querySelector('[role="listbox"]')).toBeNull();
  expect(select.required).toBe(true); expect(select.disabled).toBe(true);
});

it('aligns the menu to the outer input width rather than the inset select', () => {
  const host = render(<MistRoot><Select aria-label="币种" value="a" options={['a', 'b']} onChange={() => {}} /></MistRoot>);
  const select = host.querySelector('select')!, outer = select.closest<HTMLElement>('.mist-input')!;
  vi.spyOn(outer, 'getBoundingClientRect').mockReturnValue({ left: 120, top: 80, right: 440, bottom: 122, width: 320, height: 42, x: 120, y: 80, toJSON: () => ({}) });
  pointer(select);
  const list = host.querySelector<HTMLElement>('[role="listbox"]')!;
  expect(list.style.left).toBe('120px'); expect(list.style.width).toBe('320px');
});

it('derives aria-selected from React value, closes on outside pointerdown, and forwards ref to select', () => {
  const ref = React.createRef<HTMLSelectElement>();
  function Example() {
    const [value, setValue] = React.useState('b');
    return <MistRoot><Select ref={ref} aria-label="币种" value={value} options={[{ value: 'a', label: '人民币' }, { value: 'b', label: '美元' }]} onChange={event => setValue(event.target.value)} /></MistRoot>;
  }
  const host = render(<Example />);
  expect(ref.current).toBe(host.querySelector('select'));
  pointer(ref.current!);
  const options = host.querySelectorAll<HTMLElement>('[role="option"]');
  expect(options[0].getAttribute('aria-selected')).toBe('false');
  expect(options[1].getAttribute('aria-selected')).toBe('true');
  act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true })); });
  expect(host.querySelector('[role="listbox"]')).toBeNull();
});

it('W129: translates static Select options and placeholder in en-US while keeping preserveLabel business text verbatim', async () => {
  await act(async () => {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
  });
  try {
    const host = render(
      <MistRoot>
        <Select
          aria-label="Supplier"
          placeholder="请选择"
          value="custom-1"
          options={[
            { value: 'all', label: '全部' },
            { value: 'custom-1', label: '确认关闭', preserveLabel: true },
            { value: 'custom-2', label: '财务报表', preserveLabel: true },
            '订单管理',
          ]}
          onChange={() => {}}
        />
      </MistRoot>,
    );
    expect(host.querySelector('.mist-select-value')?.textContent).toBe('确认关闭');
    const nativeOptions = Array.from(host.querySelectorAll('select option')).map(el => el.textContent);
    expect(nativeOptions).toContain('All');
    expect(nativeOptions).toContain('Orders');
    expect(nativeOptions).toContain('确认关闭');
    expect(nativeOptions).toContain('财务报表');
    expect(nativeOptions).not.toContain('请选择');
    expect(nativeOptions).not.toContain('全部');
    expect(nativeOptions).not.toContain('订单管理');

    pointer(host.querySelector('select')!);
    const portalOptions = Array.from(host.querySelectorAll('[role="option"]')).map(el => el.textContent);
    expect(portalOptions).toEqual(nativeOptions);
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W156 Pack3: clamps active option and preserves focus when options shrink, and closes when options become empty', () => {
  function Example({ items }: { items: string[] }) {
    return <MistRoot><Select aria-label="类型" value={items[0] ?? ''} options={items} onChange={() => {}} /></MistRoot>;
  }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(() => { act(() => root.unmount()); container.remove(); });
  act(() => root.render(<Example items={['甲', '乙', '丙', '丁']} />));
  const sel = container.querySelector('select')!;
  key(sel, 'ArrowDown');
  key(document.activeElement!, 'End');
  expect(document.activeElement?.textContent).toBe('丁');

  act(() => root.render(<Example items={['甲', '乙']} />));
  expect(document.activeElement?.textContent).toBe('乙');
  expect(container.querySelectorAll('[role="option"][tabindex="0"]')).toHaveLength(1);

  act(() => root.render(<Example items={[]} />));
  expect(container.querySelector('[role="listbox"]')).toBeNull();
  expect(document.activeElement).toBe(sel);
});

it('W5-B: applies 100dvh maxHeight to Select menu with 100vh fallback when dvh is unsupported', () => {
  const origCSS = globalThis.CSS;
  try {
    Object.defineProperty(globalThis, 'CSS', {
      configurable: true,
      value: { supports: (_prop: string, val: string) => val === '100dvh' || val === '100vh' },
    });
    const host = render(<MistRoot><Select aria-label="币种" value="USD" options={['USD', 'CNY']} onChange={() => {}} /></MistRoot>);
    pointer(host.querySelector('select')!);
    expect(host.querySelector<HTMLElement>('[role="listbox"]')?.style.maxHeight).toBe('min(360px, calc(100dvh - 16px))');

    Object.defineProperty(globalThis, 'CSS', {
      configurable: true,
      value: { supports: (_prop: string, val: string) => val === '100vh' },
    });
    const hostFallback = render(<MistRoot><Select aria-label="币种二" value="USD" options={['USD', 'CNY']} onChange={() => {}} /></MistRoot>);
    pointer(hostFallback.querySelector('select')!);
    expect(hostFallback.querySelector<HTMLElement>('[role="listbox"]')?.style.maxHeight).toBe('min(360px, calc(100vh - 16px))');

    Object.defineProperty(globalThis, 'CSS', { configurable: true, value: undefined });
    const hostNoCss = render(<MistRoot><Select aria-label="币种三" value="USD" options={['USD', 'CNY']} onChange={() => {}} /></MistRoot>);
    pointer(hostNoCss.querySelector('select')!);
    expect(hostNoCss.querySelector<HTMLElement>('[role="listbox"]')?.style.maxHeight).toBe('min(360px, calc(100vh - 16px))');
  } finally {
    Object.defineProperty(globalThis, 'CSS', { configurable: true, value: origCSS });
  }
});
