// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { Dialog, Field, MistRoot, TextInput } from './index';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const cleanups: Array<() => void> = [];
function render(node: React.ReactNode) {
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  act(() => root.render(node)); cleanups.push(() => { act(() => root.unmount()); host.remove(); }); return host;
}
function click(element: Element) { act(() => (element as HTMLElement).click()); }
function key(element: EventTarget, value: string) { act(() => element.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }))); }
afterEach(() => { cleanups.splice(0).reverse().forEach(clean => clean()); document.body.replaceChildren(); vi.restoreAllMocks(); });

it('selects a valid date through a themed calendar while keeping the native change contract', () => {
  const changed = vi.fn();
  function Example() { const [date, setDate] = React.useState('2026-02-14'); return <MistRoot><Field label="交期"><TextInput aria-label="交期" type="date" min="2026-02-01" max="2026-02-28" value={date} onChange={event => { changed(event.target.value); setDate(event.target.value); }} /></Field></MistRoot>; }
  const host = render(<Example />), input = host.querySelector<HTMLInputElement>('input[type="date"]')!;
  click(host.querySelector('[aria-label="选择日期"]')!);
  const picker = host.querySelector<HTMLElement>('[data-mist-date-picker]')!;
  expect(picker.closest('.mist-root')).not.toBeNull();
  click(picker.querySelector('[aria-label="2026-02-28"]')!);
  expect(changed).toHaveBeenCalledExactlyOnceWith('2026-02-28');
  expect(input.value).toBe('2026-02-28'); expect(host.querySelector('[data-mist-date-picker]')).toBeNull();
});

it('does not invent a time when selecting an empty date-time', () => {
  const changed = vi.fn();
  function Example() { const [value, setValue] = React.useState(''); return <MistRoot><TextInput aria-label="离港时间" type="datetime-local" value={value} onChange={event => { changed(event.target.value); setValue(event.target.value); }} /></MistRoot>; }
  const host = render(<Example />); click(host.querySelector('[aria-label="选择日期"]')!);
  const picker = host.querySelector<HTMLElement>('[data-mist-date-picker]')!;
  click(picker.querySelector<HTMLButtonElement>('[data-date]:not(:disabled)')!);
  expect(changed).not.toHaveBeenCalled(); expect(picker.querySelector<HTMLButtonElement>('[data-date-apply]')?.disabled).toBe(true);
});

it('closes the calendar before its parent dialog on Escape', () => {
  const close = vi.fn();
  const host = render(<MistRoot><Dialog open onClose={close} title="日期"><TextInput aria-label="交期" type="date" value="2026-02-14" onChange={() => {}} /></Dialog></MistRoot>);
  click(host.querySelector('[aria-label="选择日期"]')!);
  const picker = host.querySelector<HTMLElement>('[data-mist-date-picker]')!;
  key(picker.querySelector<HTMLButtonElement>('[data-date]:not(:disabled)')!, 'Escape');
  expect(close).not.toHaveBeenCalled(); expect(host.querySelector('[data-mist-date-picker]')).toBeNull();
});

it('moves between days with arrow keys and returns Tab to the next dialog field', () => {
  const host = render(<MistRoot><Dialog open onClose={() => {}} title="日期"><TextInput aria-label="交期" type="date" value="2026-02-14" onChange={() => {}} /><input aria-label="下一个字段" /></Dialog></MistRoot>);
  click(host.querySelector('[aria-label="选择日期"]')!);
  const picker = host.querySelector<HTMLElement>('[data-mist-date-picker]')!, current = picker.querySelector<HTMLButtonElement>('[aria-label="2026-02-14"]')!;
  key(current, 'ArrowRight'); expect(document.activeElement?.getAttribute('aria-label')).toBe('2026-02-15');
  const clear = Array.from(picker.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === '清除')!;
  act(() => clear.focus()); key(clear, 'Tab'); expect(document.activeElement).toBe(host.querySelector('[aria-label="下一个字段"]')); expect(host.querySelector('[data-mist-date-picker]')).toBeNull();
});

it('can clear an existing optional date without inventing another value', () => {
  const changed = vi.fn();
  function Example() { const [value, setValue] = React.useState('2026-02-14'); return <MistRoot><TextInput aria-label="交期" type="date" value={value} onChange={event => { changed(event.target.value); setValue(event.target.value); }} /></MistRoot>; }
  const host = render(<Example />); click(host.querySelector('[aria-label="选择日期"]')!);
  const clear = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === '清除')!; click(clear);
  expect(changed).toHaveBeenCalledExactlyOnceWith(''); expect(host.querySelector<HTMLInputElement>('input[type="date"]')?.value).toBe('');
});

it('keeps the month value format when selecting a month', () => {
  const changed = vi.fn();
  function Example() { const [value, setValue] = React.useState('2026-02'); return <MistRoot><TextInput aria-label="月份" type="month" value={value} onChange={event => { changed(event.target.value); setValue(event.target.value); }} /></MistRoot>; }
  const host = render(<Example />); click(host.querySelector('[aria-label="选择月份"]')!);
  click(host.querySelector('[data-month="2026-03"]')!);
  expect(changed).toHaveBeenCalledExactlyOnceWith('2026-03');
  expect(host.querySelector<HTMLInputElement>('input[type="month"]')?.value).toBe('2026-03');
});

it('requires an explicit valid time before applying a time-only value', () => {
  const changed = vi.fn();
  function Example() { const [value, setValue] = React.useState(''); return <MistRoot><TextInput aria-label="安排时间" type="time" value={value} onChange={event => { changed(event.target.value); setValue(event.target.value); }} /></MistRoot>; }
  const host = render(<Example />); click(host.querySelector('[aria-label="选择时间"]')!);
  const picker = host.querySelector<HTMLElement>('[data-mist-date-picker]')!, apply = picker.querySelector<HTMLButtonElement>('[data-date-apply]')!;
  expect(apply.disabled).toBe(true); expect(changed).not.toHaveBeenCalled();
  const time = picker.querySelector<HTMLInputElement>('input[aria-label="时间"]')!;
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(time, '09:30'); time.dispatchEvent(new Event('input', { bubbles: true })); });
  expect(apply.disabled).toBe(false); click(apply);
  expect(changed).toHaveBeenCalledExactlyOnceWith('09:30');
});

it('shows a Today shortcut for date inputs when today is within [min, max] and hides it when out of range or non-date', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(2026, 4, 15, 10, 0, 0));
    const changed = vi.fn();
    function InRange() {
      const [value, setValue] = React.useState('2026-05-01');
      return <MistRoot><TextInput aria-label="交期" type="date" min="2026-05-01" max="2026-05-31" value={value} onChange={e => { changed(e.target.value); setValue(e.target.value); }} /></MistRoot>;
    }
    const host = render(<InRange />);
    click(host.querySelector('[aria-label="选择日期"]')!);
    const picker = host.querySelector<HTMLElement>('[data-mist-date-picker]')!;
    const todayBtn = Array.from(picker.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === '今天')!;
    expect(todayBtn).toBeDefined();
    click(todayBtn);
    expect(changed).toHaveBeenCalledExactlyOnceWith('2026-05-15');
    expect(host.querySelector<HTMLInputElement>('input[type="date"]')?.value).toBe('2026-05-15');
    expect(host.querySelector('[data-mist-date-picker]')).toBeNull();

    // Out of range: max < today -> Today button must not be rendered
    const outHost = render(<MistRoot><TextInput aria-label="历史交期" type="date" min="2026-01-01" max="2026-05-14" value="2026-05-01" onChange={() => {}} /></MistRoot>);
    click(outHost.querySelector('[aria-label="选择日期"]')!);
    const outPicker = outHost.querySelector<HTMLElement>('[data-mist-date-picker]')!;
    expect(Array.from(outPicker.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === '今天')).toBeUndefined();

    // Out of range: min > today -> Today button must not be rendered
    const futureHost = render(<MistRoot><TextInput aria-label="未来交期" type="date" min="2026-05-16" max="2026-06-30" value="2026-05-20" onChange={() => {}} /></MistRoot>);
    click(futureHost.querySelector('[aria-label="选择日期"]')!);
    const futurePicker = futureHost.querySelector<HTMLElement>('[data-mist-date-picker]')!;
    expect(Array.from(futurePicker.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === '今天')).toBeUndefined();

    // Non-date types (month) -> Today button must not be rendered
    const monthHost = render(<MistRoot><TextInput aria-label="月份" type="month" value="2026-05" onChange={() => {}} /></MistRoot>);
    click(monthHost.querySelector('[aria-label="选择月份"]')!);
    const monthPicker = monthHost.querySelector<HTMLElement>('[data-mist-date-picker]')!;
    expect(Array.from(monthPicker.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === '今天')).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it('marks the auxiliary calendar trigger with data-ai-guide-ignore so UI-Agent scans only the native input', () => {
  const host = render(
    <MistRoot>
      <TextInput aria-label="交期" type="date" value="2026-05-01" onChange={() => {}} />
      <TextInput aria-label="月份" type="month" value="2026-05" onChange={() => {}} />
      <TextInput aria-label="时间" type="time" value="09:30" onChange={() => {}} />
    </MistRoot>,
  );
  const triggers = Array.from(host.querySelectorAll<HTMLButtonElement>('.mist-date-trigger'));
  expect(triggers).toHaveLength(3);
  for (const trigger of triggers) {
    expect(trigger.getAttribute('data-ai-guide-ignore')).toBe('true');
  }
});

it('closes the calendar on outside pointerdown and skips opening on readOnly input pointerdown', () => {
  const host = render(
    <MistRoot>
      <TextInput aria-label="交期" type="date" value="2026-05-01" onChange={() => {}} />
      <TextInput aria-label="只读交期" type="date" value="2026-05-02" readOnly />
    </MistRoot>,
  );
  click(host.querySelector('[aria-label="选择日期"]')!);
  expect(host.querySelector('[data-mist-date-picker]')).not.toBeNull();
  act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true })); });
  expect(host.querySelector('[data-mist-date-picker]')).toBeNull();
  const readOnlyInput = host.querySelector<HTMLInputElement>('[aria-label="只读交期"]')!;
  const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
  act(() => { readOnlyInput.dispatchEvent(down); });
  expect(down.defaultPrevented).toBe(false);
  expect(host.querySelector('[data-mist-date-picker]')).toBeNull();
});

it('W76 P1-6: keeps focus on month nav button when flipping months while still focusing the target day on arrow crossing', () => {
  const host = render(<MistRoot><TextInput aria-label="交期" type="date" value="2026-02-28" onChange={() => {}} /></MistRoot>);
  click(host.querySelector('[aria-label="选择日期"]')!);
  const picker = host.querySelector<HTMLElement>('[data-mist-date-picker]')!;
  const nextMonth = picker.querySelector<HTMLButtonElement>('[aria-label="下个月"]')!;
  act(() => { nextMonth.focus(); nextMonth.click(); });
  expect(document.activeElement).toBe(nextMonth);
  expect(picker.querySelector('[data-date="2026-03-01"]')).not.toBeNull();

  const prevMonth = picker.querySelector<HTMLButtonElement>('[aria-label="上个月"]')!;
  act(() => { prevMonth.focus(); prevMonth.click(); });
  expect(document.activeElement).toBe(prevMonth);

  const feb28 = picker.querySelector<HTMLButtonElement>('[data-date="2026-02-28"]')!;
  act(() => feb28.focus());
  key(feb28, 'ArrowRight');
  expect(document.activeElement?.getAttribute('data-date')).toBe('2026-03-01');
});

it('W76 P1-6: normalizes compact time input like 930 to 09:30 on blur and submits on Enter', () => {
  const changed = vi.fn();
  function Example() {
    const [value, setValue] = React.useState('');
    return <MistRoot><TextInput aria-label="时间" type="time" value={value} onChange={e => { changed(e.target.value); setValue(e.target.value); }} /></MistRoot>;
  }
  const host = render(<Example />);
  click(host.querySelector('[aria-label="选择时间"]')!);
  const timeInput = host.querySelector<HTMLInputElement>('input[data-time-entry]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(timeInput, '930');
    timeInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(timeInput.value).toBe('930');
  act(() => { timeInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
  expect(timeInput.value).toBe('09:30');
  key(timeInput, 'Enter');
  expect(changed).toHaveBeenCalledExactlyOnceWith('09:30');
  expect(host.querySelector('[data-mist-date-picker]')).toBeNull();
});

it('W76 P1-6: skips opening on touch scroll/drag and drives Clear button from controlled value', () => {
  function Example() {
    const [value, setValue] = React.useState('2026-05-01');
    return (
      <MistRoot>
        <TextInput aria-label="交期" type="date" value={value} onChange={e => setValue(e.target.value)} />
        <button type="button" onClick={() => setValue('')}>外部清空</button>
      </MistRoot>
    );
  }
  const host = render(<Example />);
  const input = host.querySelector<HTMLInputElement>('input[type="date"]')!;

  const touchDown = new Event('pointerdown', { bubbles: true, cancelable: true });
  Object.assign(touchDown, { button: 0, pointerType: 'touch', clientX: 10, clientY: 10 });
  act(() => { input.dispatchEvent(touchDown); });
  expect(touchDown.defaultPrevented).toBe(false);
  expect(host.querySelector('[data-mist-date-picker]')).toBeNull();

  const touchMove = new Event('pointermove', { bubbles: true, cancelable: true });
  Object.assign(touchMove, { pointerType: 'touch', clientX: 10, clientY: 40 });
  act(() => { input.dispatchEvent(touchMove); input.click(); });
  expect(host.querySelector('[data-mist-date-picker]')).toBeNull();

  const tapDown = new Event('pointerdown', { bubbles: true, cancelable: true });
  Object.assign(tapDown, { button: 0, pointerType: 'touch', clientX: 10, clientY: 10 });
  act(() => { input.dispatchEvent(tapDown); input.click(); });
  expect(host.querySelector('[data-mist-date-picker]')).not.toBeNull();
  const clearBtn = () => Array.from(host.querySelectorAll<HTMLButtonElement>('[data-mist-date-picker] button')).find(b => b.textContent === '清除');
  expect(clearBtn()).toBeDefined();

  click(Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === '外部清空')!);
  expect(clearBtn()).toBeUndefined();
});

it('W156 Pack3: marks inline calendar dialog aria-modal="false" and hides leading spacer spans from screen readers', () => {
  const host = render(<MistRoot><TextInput aria-label="交期" type="date" value="2026-02-14" onChange={() => {}} /></MistRoot>);
  click(host.querySelector('[aria-label="选择日期"]')!);
  const picker = host.querySelector<HTMLElement>('[data-mist-date-picker]')!;
  expect(picker.getAttribute('role')).toBe('dialog');
  expect(picker.getAttribute('aria-modal')).toBe('false');
  // 2026-02-01 is Sunday -> 6 leading blank spacer spans
  const emptySpans = Array.from(picker.querySelectorAll('.mist-date-grid > span:empty'));
  expect(emptySpans.length).toBe(6);
  expect(emptySpans.every(span => span.getAttribute('aria-hidden') === 'true')).toBe(true);
});

it('W5-B: applies 100dvh maxHeight to DateInput popover and falls back to 100vh when dvh is unsupported', () => {
  const origCSS = globalThis.CSS;
  try {
    Object.defineProperty(globalThis, 'CSS', {
      configurable: true,
      value: { supports: (_prop: string, val: string) => val === '100dvh' || val === '100vh' },
    });
    const host = render(<MistRoot><TextInput aria-label="交期" type="date" value="2026-02-14" onChange={() => {}} /></MistRoot>);
    click(host.querySelector('[aria-label="选择日期"]')!);
    expect(host.querySelector<HTMLElement>('[data-mist-date-picker]')?.style.maxHeight).toBe('calc(100dvh - 16px)');

    Object.defineProperty(globalThis, 'CSS', {
      configurable: true,
      value: { supports: (_prop: string, val: string) => val === '100vh' },
    });
    const hostFallback = render(<MistRoot><TextInput aria-label="交期二" type="date" value="2026-02-14" onChange={() => {}} /></MistRoot>);
    click(hostFallback.querySelector('[aria-label="选择日期"]')!);
    expect(hostFallback.querySelector<HTMLElement>('[data-mist-date-picker]')?.style.maxHeight).toBe('calc(100vh - 16px)');

    Object.defineProperty(globalThis, 'CSS', { configurable: true, value: undefined });
    const hostNoCss = render(<MistRoot><TextInput aria-label="交期三" type="date" value="2026-02-14" onChange={() => {}} /></MistRoot>);
    click(hostNoCss.querySelector('[aria-label="选择日期"]')!);
    expect(hostNoCss.querySelector<HTMLElement>('[data-mist-date-picker]')?.style.maxHeight).toBe('calc(100vh - 16px)');
  } finally {
    Object.defineProperty(globalThis, 'CSS', { configurable: true, value: origCSS });
  }
});
