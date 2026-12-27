// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ActionMenu, AssistantDrawer, CommandPalette, Dialog, Drawer, Dropdown, EmptyState, MistRoot, MistTopbar, Switch, ToastProvider, useToast } from './index';
import { MoreHorizontal } from 'lucide-react';
import { writeDevice } from '../../services/devicePreferences';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../services/interfaceLanguage';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: Array<() => void> = [];
function render(element: React.ReactNode) {
  const container = document.createElement('div'); document.body.append(container);
  const root: Root = createRoot(container);
  act(() => root.render(element));
  cleanups.push(() => { act(() => root.unmount()); container.remove(); });
  return container;
}
function key(target: EventTarget, key: string, shiftKey = false) {
  act(() => target.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })));
}
function click(element: HTMLElement) { act(() => element.click()); }
afterEach(() => { cleanups.splice(0).reverse().forEach(fn => fn()); document.body.replaceChildren(); });

it('names the dialog, portals inside its Mist theme, traps Tab and restores its opener', () => {
  const opener = document.createElement('button'); document.body.append(opener); opener.focus();
  function Example() {
    const [open, setOpen] = React.useState(true);
    return <MistRoot theme="dark"><Dialog open={open} onClose={() => setOpen(false)} title="确认订单" description="确认当前版本"
      footer={<button>确认</button>}><input aria-label="备注" /></Dialog></MistRoot>;
  }
  const host = render(<Example />);
  const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.closest('.mist-root')?.getAttribute('data-theme')).toBe('dark');
  expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe('确认订单');
  expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toBe('确认当前版本');
  const first = dialog.querySelector<HTMLButtonElement>('button')!, last = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button')).at(-1)!;
  expect(document.activeElement).toBe(first);
  act(() => last.focus()); key(last, 'Tab'); expect(document.activeElement).toBe(first);
  key(first, 'Tab', true); expect(document.activeElement).toBe(last);
  key(last, 'Escape'); expect(host.querySelector('[role="dialog"]')).toBeNull(); expect(document.activeElement).toBe(opener);
});

it('keeps drawer focus inside and returns to the real trigger after Escape', () => {
  function Example() {
    const [open, setOpen] = React.useState(false);
    return <MistRoot><button onClick={() => setOpen(true)}>账号</button><Drawer open={open} onClose={() => setOpen(false)} title="账号操作">
      <button>设置</button><button>退出</button>
    </Drawer><button>外部动作</button></MistRoot>;
  }
  const host = render(<Example />), trigger = host.querySelector<HTMLButtonElement>('button')!;
  act(() => trigger.focus()); click(trigger);
  const drawer = host.querySelector<HTMLElement>('[role="dialog"]')!;
  const outside = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === '外部动作')!;
  act(() => outside.focus()); expect(drawer.contains(document.activeElement)).toBe(true);
  key(document.activeElement!, 'Escape'); expect(host.querySelector('[role="dialog"]')).toBeNull(); expect(document.activeElement).toBe(trigger);
});

it('restores the opener after a close commit resets focus to the page body', async () => {
  const oldTabIndex=document.body.getAttribute('tabindex');document.body.tabIndex=-1;
  try {
    const opener=document.createElement('button');document.body.append(opener);opener.focus();
    function Example(){const[open,setOpen]=React.useState(true);React.useLayoutEffect(()=>{if(!open)document.body.focus();},[open]);return <MistRoot><Dialog open={open} onClose={()=>setOpen(false)} title="退款"><input aria-label="退款金额"/></Dialog></MistRoot>;}
    const host=render(<Example/>);await act(async()=>{document.activeElement!.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));});
    expect(host.querySelector('[role="dialog"]')).toBeNull();expect(document.activeElement).toBe(opener);
  } finally { if(oldTabIndex===null)document.body.removeAttribute('tabindex');else document.body.setAttribute('tabindex',oldTabIndex); }
});

it('does not replace an explicit focus destination chosen while closing', async () => {
  const opener=document.createElement('button'),next=document.createElement('button');document.body.append(opener,next);opener.focus();
  function Example(){const[open,setOpen]=React.useState(true);React.useLayoutEffect(()=>{if(!open)next.focus();},[open]);return <MistRoot><Dialog open={open} onClose={()=>setOpen(false)} title="退款"><input aria-label="退款金额"/></Dialog></MistRoot>;}
  render(<Example/>);await act(async()=>{document.activeElement!.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));});
  expect(document.activeElement).toBe(next);
});

it('portals a dropdown out of a clipping ancestor into the nearest MistRoot and selects by keyboard', () => {
  const change = vi.fn();
  const host = render(<MistRoot theme="light"><MistRoot theme="dark"><div style={{ overflow: 'hidden' }}>
    <Dropdown label="状态" value="pending" options={[{ value: 'pending', label: '待确认' }, { value: 'done', label: '完成' }]} onChange={change} />
  </div></MistRoot></MistRoot>);
  const trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
  act(() => trigger.focus()); key(trigger, 'ArrowDown');
  const menu = host.querySelector<HTMLElement>('[role="menu"]')!;
  expect(menu.parentElement).toBe(trigger.closest('.mist-root'));
  expect(menu.closest('.mist-root')?.getAttribute('data-theme')).toBe('dark');
  key(document.activeElement!, 'End'); expect(document.activeElement?.textContent).toBe('完成');
  click(document.activeElement as HTMLElement);
  expect(change).toHaveBeenCalledWith('done'); expect(host.querySelector('[role="menu"]')).toBeNull(); expect(document.activeElement).toBe(trigger);
});

it('keeps a modal-owned portal menu focused, closes only the menu on Escape and resumes Tab after its trigger', () => {
  const close = vi.fn();
  const host = render(<MistRoot><Dialog open onClose={close} title="匹配筛选"><Dropdown label="仓库" value="a"
    options={[{ value: 'a', label: '甲仓' }, { value: 'b', label: '乙仓' }]} onChange={() => {}} /><input aria-label="下一字段" /></Dialog></MistRoot>);
  const trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
  click(trigger); expect(document.activeElement?.getAttribute('role')).toBe('menuitemradio');
  key(document.activeElement!, 'Escape'); expect(close).not.toHaveBeenCalled(); expect(document.activeElement).toBe(trigger);
  click(trigger); key(document.activeElement!, 'Tab');
  expect(document.activeElement).toBe(host.querySelector('[aria-label="下一字段"]')); expect(host.querySelector('[role="menu"]')).toBeNull();
});

it('dismisses only the top nested modal and restores focus to its parent trigger', () => {
  const parentClose = vi.fn();
  function Example() {
    const [child, setChild] = React.useState(false);
    return <MistRoot><Dialog open onClose={parentClose} title="父任务"><button onClick={() => setChild(true)}>查看子任务</button>
      <Dialog open={child} onClose={() => setChild(false)} title="子任务"><input aria-label="子字段" /></Dialog>
    </Dialog></MistRoot>;
  }
  const host = render(<Example />), trigger = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === '查看子任务')!;
  act(() => trigger.focus()); click(trigger);
  expect(host.querySelectorAll('[role="dialog"]')).toHaveLength(2);
  key(document.activeElement!, 'Escape'); expect(parentClose).not.toHaveBeenCalled(); expect(host.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(document.activeElement).toBe(trigger);
});

it('resets a controlled search on opening and executes a real result after typing', () => {
  const run = vi.fn();
  function Example() {
    const [open, setOpen] = React.useState(false), [query, setQuery] = React.useState('旧查询');
    return <MistRoot><button onClick={() => setOpen(true)}>搜索</button><CommandPalette open={open} onClose={() => setOpen(false)} query={query} onQueryChange={setQuery}
      items={query === '订单' ? [{ id: 'order', group: '订单', label: '订单 SO-1', run }] : []} /></MistRoot>;
  }
  const host = render(<Example />); click(host.querySelector<HTMLButtonElement>('button')!);
  const input = host.querySelector<HTMLInputElement>('input')!;
  expect(input.value).toBe('');
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '订单');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.querySelector('.mist-palette-it')?.textContent).toContain('订单 SO-1');
  key(input, 'Enter'); expect(run).toHaveBeenCalledTimes(1); expect(host.querySelector('[role="dialog"]')).toBeNull();
});

it('shows an explicit no-match empty state while preserving the open-all-search-results entry', () => {
  const openSearchAll = vi.fn();
  const openOrder = vi.fn();
  function Example() {
    const [open, setOpen] = React.useState(true);
    const [query, setQuery] = React.useState('');
    const items = [
      { id: 'order-1', group: '订单', label: '订单 SO-1', run: openOrder },
      ...(query.trim() ? [{ id: 'search-all', group: '搜索', label: '打开搜索结果页查看全部', keywords: query.trim(), run: openSearchAll }] : []),
    ];
    return <MistRoot><CommandPalette open={open} onClose={() => setOpen(false)} query={query} onQueryChange={setQuery} items={items} /></MistRoot>;
  }
  const host = render(<Example />);
  const input = host.querySelector<HTMLInputElement>('input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '不存在的单号XYZ');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.textContent).toContain('未找到匹配结果');
  expect(host.textContent).toContain('打开搜索结果页查看全部');
  key(input, 'Enter');
  expect(openSearchAll).toHaveBeenCalledTimes(1);
  expect(openOrder).not.toHaveBeenCalled();
});


it('clears the toast timer on unmount so no callback outlives the workspace', () => {
  vi.useFakeTimers();
  try {
    function Trigger() { const toast=useToast(); return <button onClick={()=>toast('已保存')}>保存</button>; }
    const host=render(<MistRoot><ToastProvider><Trigger /></ToastProvider></MistRoot>);
    click(host.querySelector<HTMLButtonElement>('button')!);
    expect(host.querySelector('[role="status"]')?.textContent).toContain('已保存');
    expect(vi.getTimerCount()).toBe(1);
    cleanups.pop()!();
    expect(vi.getTimerCount()).toBe(0);
    act(()=>vi.advanceTimersByTime(2600));
  } finally { vi.useRealTimers(); }
});

it('replaces an earlier toast timer and expires only the latest feedback', () => {
  vi.useFakeTimers();
  try {
    function Trigger() { const toast=useToast(); return <><button onClick={()=>toast('首次保存')}>首次</button><button onClick={()=>toast('再次保存')}>再次</button></>; }
    const host=render(<MistRoot><ToastProvider><Trigger /></ToastProvider></MistRoot>);
    const buttons=host.querySelectorAll<HTMLButtonElement>('button');
    click(buttons[0]);act(()=>vi.advanceTimersByTime(1000));click(buttons[1]);
    expect(vi.getTimerCount()).toBe(1);
    act(()=>vi.advanceTimersByTime(1600));
    expect(host.querySelector('[role="status"]')?.textContent).toContain('再次保存');
    act(()=>vi.advanceTimersByTime(1000));
    expect(host.querySelector('[role="status"]')).toBeNull();
  } finally { vi.useRealTimers(); }
});

it('translates toast text in English and gives bad toasts alert role with 4500ms timeout', () => {
  vi.useFakeTimers();
  try {
    writeDevice('locale', 'en-US');
    function Trigger() {
      const toast = useToast();
      return <>
        <button onClick={() => toast('草稿已保存')}>save</button>
        <button onClick={() => toast('操作未保存，请重试', 'bad')}>fail</button>
      </>;
    }
    const host = render(<MistRoot><ToastProvider><Trigger /></ToastProvider></MistRoot>);
    const buttons = host.querySelectorAll<HTMLButtonElement>('button');
    click(buttons[0]);
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Draft saved');
    click(buttons[1]);
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Action not saved. Try again.');
    act(() => vi.advanceTimersByTime(2600));
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    act(() => vi.advanceTimersByTime(1900));
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    writeDevice('locale', 'zh-CN');
    vi.useRealTimers();
  }
});

it('tags ActionMenu portal with its dialog owner so keyboard focus stays in the menu and Escape closes only the menu', () => {
  const closeDialog = vi.fn(), selectFirst = vi.fn(), selectSecond = vi.fn();
  const host = render(
    <MistRoot>
      <Dialog open onClose={closeDialog} title="操作弹窗">
        <ActionMenu
          label="更多操作"
          icon={MoreHorizontal}
          items={[
            { label: '编辑', onSelect: selectFirst },
            { label: '删除', tone: 'bad', onSelect: selectSecond },
          ]}
        />
      </Dialog>
    </MistRoot>,
  );
  const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
  const trigger = dialog.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
  click(trigger);
  const menu = host.querySelector<HTMLElement>('[role="menu"]')!;
  expect(menu.dataset.mistOwner).toBe(dialog.id);
  expect(document.activeElement?.getAttribute('role')).toBe('menuitem');
  expect(document.activeElement?.textContent).toBe('编辑');
  key(document.activeElement!, 'ArrowDown');
  expect(document.activeElement?.textContent).toBe('删除');
  key(document.activeElement!, 'Escape');
  expect(closeDialog).not.toHaveBeenCalled();
  expect(host.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it('supports multi-word search, relevance ranking, IME guard, Home/End, scrollIntoView, and combobox ARIA', () => {
  const ran: string[] = [];
  const items = [
    { id: 'kw', group: '订单', label: 'SO-900', hint: 'Cedar', keywords: 'po-888 wool', run: () => ran.push('kw') },
    { id: 'hint', group: '订单', label: 'SO-901', hint: 'PO-888', keywords: 'wool', run: () => ran.push('hint') },
    { id: 'contains', group: '订单', label: '客户 PO-888 订单', keywords: 'wool', run: () => ran.push('contains') },
    { id: 'prefix', group: '订单', label: 'PO-888-A', keywords: 'wool', run: () => ran.push('prefix') },
    { id: 'exact', group: '订单', label: 'PO-888', keywords: 'wool', run: () => ran.push('exact') },
    { id: 'search-all', group: '搜索', label: '打开搜索结果页查看全部', keywords: 'po-888', run: () => ran.push('search-all') },
  ];
  const onClose = vi.fn();
  const host = render(<MistRoot><CommandPalette open onClose={onClose} items={items} /></MistRoot>);
  const input = host.querySelector<HTMLInputElement>('input')!;
  const listbox = host.querySelector<HTMLElement>('[role="listbox"]')!;
  expect(input.getAttribute('role')).toBe('combobox');
  expect(input.getAttribute('aria-expanded')).toBe('true');
  expect(input.getAttribute('aria-controls')).toBe(listbox.id);

  // Relevance ranking: exact > prefix > label contains > hint > keywords > search-all
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'PO-888');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const rankedOptions = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="option"]'));
  expect(rankedOptions.map(el => el.textContent)).toEqual([
    'PO-888',
    'PO-888-A',
    '客户 PO-888 订单',
    'SO-901PO-888',
    'SO-900Cedar',
    '打开搜索结果页查看全部',
  ]);
  expect(rankedOptions[0].getAttribute('aria-selected')).toBe('true');
  expect(input.getAttribute('aria-activedescendant')).toBe(rankedOptions[0].id);

  // Multi-word AND search across label/hint/keywords
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'cedar wool po-888');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const multiOptions = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="option"]'));
  expect(multiOptions).toHaveLength(1);
  expect(multiOptions[0].textContent).toContain('SO-900');

  // Reset to full list to test Home/End, scrollIntoView, and IME guard
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'PO-888');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const allOpts = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="option"]'));
  const scrollSpy = vi.fn();
  allOpts.forEach(opt => { (opt as HTMLElement & { scrollIntoView?: typeof scrollSpy }).scrollIntoView = scrollSpy; });

  key(input, 'End');
  expect(allOpts.at(-1)!.getAttribute('aria-selected')).toBe('true');
  expect(input.getAttribute('aria-activedescendant')).toBe(allOpts.at(-1)!.id);
  expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });

  key(input, 'Home');
  expect(allOpts[0].getAttribute('aria-selected')).toBe('true');
  expect(input.getAttribute('aria-activedescendant')).toBe(allOpts[0].id);

  // IME composing Enter (isComposing=true and keyCode=229) must not execute or close
  const imeEvent1 = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
  act(() => { input.dispatchEvent(imeEvent1); });
  expect(ran).toEqual([]);
  expect(onClose).not.toHaveBeenCalled();

  const imeEvent2 = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  Object.defineProperty(imeEvent2, 'keyCode', { value: 229 });
  act(() => { input.dispatchEvent(imeEvent2); });
  expect(ran).toEqual([]);
  expect(onClose).not.toHaveBeenCalled();

  // Real Enter prevents default and executes the active item
  const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  act(() => { input.dispatchEvent(enterEvent); });
  expect(enterEvent.defaultPrevented).toBe(true);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(ran).toEqual(['exact']);
});

it('keeps persistent aria-live regions mounted, pauses toast countdown on hover/focus, and lets bad toasts close manually', () => {
  vi.useFakeTimers();
  try {
    function Trigger() {
      const toast = useToast();
      return <>
        <button onClick={() => toast('已保存')}>ok</button>
        <button onClick={() => toast('操作未保存，请重试', 'bad')}>bad</button>
        <button>外部按钮</button>
      </>;
    }
    const host = render(<MistRoot><ToastProvider><Trigger /></ToastProvider></MistRoot>);
    // Persistent aria-live containers exist before any toast appears, without matching status/alert roles
    expect(host.querySelector('[aria-live="polite"]')).not.toBeNull();
    expect(host.querySelector('[aria-live="assertive"]')).not.toBeNull();
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();

    const buttons = host.querySelectorAll<HTMLButtonElement>('button');
    // 1. Hover pauses ok toast and resumes remaining duration on mouse leave
    click(buttons[0]);
    const okToast = host.querySelector<HTMLElement>('[role="status"]')!;
    expect(okToast.closest('[aria-live="polite"]')).not.toBeNull();
    expect(okToast.querySelector('[aria-label="关闭提示"]')).toBeNull();
    act(() => vi.advanceTimersByTime(1000));
    act(() => { okToast.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(5000));
    expect(host.querySelector('[role="status"]')).not.toBeNull();
    act(() => { okToast.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: buttons[2] })); });
    expect(vi.getTimerCount()).toBe(1);
    act(() => vi.advanceTimersByTime(1599));
    expect(host.querySelector('[role="status"]')).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(host.querySelector('[role="status"]')).toBeNull();

    // 2. Focus pauses bad toast, internal focus shift to close button keeps it paused, and blur resumes remaining time
    click(buttons[1]);
    const badToast = host.querySelector<HTMLElement>('[role="alert"]')!;
    expect(badToast.closest('[aria-live="assertive"]')).not.toBeNull();
    const closeBtn = badToast.querySelector<HTMLButtonElement>('button[aria-label="关闭提示"]')!;
    expect(closeBtn).not.toBeNull();
    act(() => vi.advanceTimersByTime(1500));
    act(() => badToast.focus());
    // Flush jsdom's 0ms selectionchange timer queued by focus(), verifying the toast timer itself is cleared
    act(() => vi.advanceTimersByTime(0));
    expect(vi.getTimerCount()).toBe(0);
    // Moving focus inside toast to the close button must not resume countdown
    act(() => closeBtn.focus());
    act(() => vi.advanceTimersByTime(0));
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(6000));
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    // Blurring outside resumes remaining 3000ms
    act(() => buttons[2].focus());
    act(() => vi.advanceTimersByTime(0));
    expect(vi.getTimerCount()).toBe(1);
    act(() => vi.advanceTimersByTime(2999));
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(host.querySelector('[role="alert"]')).toBeNull();

    // 3. Clicking close button dismisses bad toast immediately and clears timer without reviving on blur
    click(buttons[1]);
    const badToast2 = host.querySelector<HTMLElement>('[role="alert"]')!;
    const closeBtn2 = badToast2.querySelector<HTMLButtonElement>('button[aria-label="关闭提示"]')!;
    act(() => closeBtn2.focus());
    click(closeBtn2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    act(() => vi.advanceTimersByTime(0));
    expect(vi.getTimerCount()).toBe(0);
    act(() => buttons[2].focus());
    act(() => vi.advanceTimersByTime(0));
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps focus in floating AssistantDrawer textarea during Dialog or Drawer and closes float before underlying modal on Escape', () => {
  const opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();

  function ModalWithXiaozhu({ kind }: { kind: 'dialog' | 'drawer' }) {
    const [modalOpen, setModalOpen] = React.useState(true);
    const [aiOpen, setAiOpen] = React.useState(true);
    const modal = kind === 'dialog'
      ? <Dialog open={modalOpen} onClose={() => setModalOpen(false)} title="新建订单"><input aria-label="客户名称" /></Dialog>
      : <Drawer open={modalOpen} onClose={() => setModalOpen(false)} title="订单抽屉"><input aria-label="客户名称" /></Drawer>;
    return (
      <MistRoot>
        {modal}
        <AssistantDrawer open={aiOpen} onClose={() => setAiOpen(false)} onSend={() => {}} messages={[]} />
      </MistRoot>
    );
  }

  for (const kind of ['dialog', 'drawer'] as const) {
    act(() => opener.focus());
    const host = render(<ModalWithXiaozhu kind={kind} />);
    const modal = host.querySelector<HTMLElement>('[role="dialog"]')!;
    const floatPanel = host.querySelector<HTMLElement>('.mist-ai-float')!;
    const textarea = floatPanel.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(modal).not.toBeNull();
    expect(textarea).not.toBeNull();

    // 聚焦悬浮小竹输入框后，焦点留在 textarea 绝不被底层弹窗踢回
    act(() => textarea.focus());
    expect(document.activeElement).toBe(textarea);

    // 在小竹输入框里按 Tab 不被底层弹窗焦点陷阱抢走
    key(textarea, 'Tab');
    expect(modal.contains(document.activeElement)).toBe(false);

    // 第 1 次按 Escape：仅关闭悬浮小竹，底层 Dialog/Drawer 保持打开
    act(() => textarea.focus());
    key(textarea, 'Escape');
    expect(host.querySelector('.mist-ai-float')).toBeNull();
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();

    // 第 2 次按 Escape：关闭底层业务窗并恢复焦点到触发器
    const modalInput = host.querySelector<HTMLElement>('[aria-label="客户名称"]')!;
    act(() => modalInput.focus());
    key(modalInput, 'Escape');
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);

    cleanups.pop()!();
  }
});

it('exempts floating capsule and guide card focus from modal focus trap while closing modal on Escape when float is minimized', () => {
  const onModalClose = vi.fn();
  const host = render(
    <MistRoot>
      <Dialog open onClose={onModalClose} title="审批抽屉">
        <input aria-label="审批意见" />
      </Dialog>
      <AssistantDrawer open={false} onClose={() => {}} onOpen={() => {}} floatingTrigger onSend={() => {}} messages={[]} />
      <div className="mist-guide-card">
        <button type="button">下一步引导</button>
      </div>
    </MistRoot>,
  );
  const capsule = host.querySelector<HTMLButtonElement>('.mist-ai-capsule')!;
  const guideBtn = host.querySelector<HTMLButtonElement>('.mist-guide-card button')!;
  expect(capsule).not.toBeNull();
  expect(guideBtn).not.toBeNull();

  act(() => capsule.focus());
  expect(document.activeElement).toBe(capsule);

  act(() => guideBtn.focus());
  expect(document.activeElement).toBe(guideBtn);

  // 小竹未展开（仅胶囊态）时按 Escape 正常关闭底层弹窗
  const input = host.querySelector<HTMLInputElement>('[aria-label="审批意见"]')!;
  act(() => input.focus());
  key(input, 'Escape');
  expect(onModalClose).toHaveBeenCalledTimes(1);
});

it('W58: closes an upper-layer Dialog or CommandPalette on Escape even when an expanded .mist-ai-float is present, while keeping Escape inside .mist-ai-float from closing the modal', () => {
  const onDialogClose = vi.fn();
  const host = render(
    <MistRoot>
      <div className="mist-ai-float">
        <textarea aria-label="悬浮助手输入" />
      </div>
      <Dialog open onClose={onDialogClose} title="上层业务弹窗">
        <input aria-label="上层字段" />
      </Dialog>
    </MistRoot>,
  );
  const floatTextarea = host.querySelector<HTMLTextAreaElement>('[aria-label="悬浮助手输入"]')!;
  const modalInput = host.querySelector<HTMLInputElement>('[aria-label="上层字段"]')!;

  // 焦点位于展开的 .mist-ai-float 内时不穿透关闭业务弹窗
  act(() => floatTextarea.focus());
  key(floatTextarea, 'Escape');
  expect(onDialogClose).not.toHaveBeenCalled();

  // 焦点位于顶层模态（非 .mist-ai-float）内且未被小竹拦截时，按 Escape 正常关闭顶层模态
  act(() => modalInput.focus());
  key(modalInput, 'Escape');
  expect(onDialogClose).toHaveBeenCalledTimes(1);
});

it('W66 P2-19: guards empty ActionMenu arrow navigation and avoids duplicate label key warnings', () => {
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const emptyHost = render(
      <MistRoot>
        <ActionMenu label="空菜单" icon={MoreHorizontal} items={[]} />
      </MistRoot>,
    );
    const emptyTrigger = emptyHost.querySelector<HTMLButtonElement>('button[aria-label="空菜单"]')!;
    act(() => emptyTrigger.click());
    const emptyMenu = emptyHost.querySelector<HTMLElement>('[role="menu"]')!;
    expect(() => key(emptyMenu, 'ArrowDown')).not.toThrow();
    expect(() => key(emptyMenu, 'ArrowUp')).not.toThrow();

    const dupHost = render(
      <MistRoot>
        <ActionMenu
          label="重复菜单"
          icon={MoreHorizontal}
          items={[
            { label: '查看', onSelect: () => {} },
            { label: '查看', onSelect: () => {} },
          ]}
        />
      </MistRoot>,
    );
    const dupTrigger = dupHost.querySelector<HTMLButtonElement>('button[aria-label="重复菜单"]')!;
    act(() => dupTrigger.click());
    expect(dupHost.querySelectorAll('[role="menuitem"]')).toHaveLength(2);
    expect(errorSpy.mock.calls.flat().join(' ')).not.toMatch(/same key/i);
  } finally {
    errorSpy.mockRestore();
  }
});

it('W76 P1-7: does not re-bind Dropdown resize/scroll listeners when navigating options with arrow keys', () => {
  const addSpy = vi.spyOn(window, 'addEventListener');
  const removeSpy = vi.spyOn(window, 'removeEventListener');
  try {
    const host = render(
      <MistRoot>
        <Dropdown
          label="状态"
          value="a"
          options={[
            { value: 'a', label: '甲' },
            { value: 'b', label: '乙' },
            { value: 'c', label: '丙' },
          ]}
          onChange={() => {}}
        />
      </MistRoot>,
    );
    const trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
    click(trigger);
    const initialAdds = addSpy.mock.calls.filter(([name]) => name === 'resize' || name === 'scroll').length;
    const initialRemoves = removeSpy.mock.calls.filter(([name]) => name === 'resize' || name === 'scroll').length;
    expect(initialAdds).toBe(2);
    expect(initialRemoves).toBe(0);

    key(document.activeElement!, 'ArrowDown');
    expect(document.activeElement?.textContent).toBe('乙');
    key(document.activeElement!, 'ArrowDown');
    expect(document.activeElement?.textContent).toBe('丙');

    expect(addSpy.mock.calls.filter(([name]) => name === 'resize' || name === 'scroll').length).toBe(2);
    expect(removeSpy.mock.calls.filter(([name]) => name === 'resize' || name === 'scroll').length).toBe(0);
  } finally {
    addSpy.mockRestore();
    removeSpy.mockRestore();
  }
});

function extractMediaBlocks(css: string, mediaQuery: string): string {
  const target = `@media ${mediaQuery}`;
  const blocks: string[] = [];
  let cursor = 0;
  while (cursor < css.length) {
    const idx = css.indexOf(target, cursor);
    if (idx === -1) break;
    const braceStart = css.indexOf('{', idx + target.length);
    if (braceStart === -1) break;
    if (css.slice(idx + target.length, braceStart).trim() !== '') { cursor = braceStart; continue; }
    let depth = 0;
    let end = braceStart;
    for (; end < css.length; end++) {
      if (css[end] === '{') depth++;
      else if (css[end] === '}') {
        depth--;
        if (depth === 0) break;
      }
    }
    blocks.push(css.slice(braceStart + 1, end));
    cursor = end + 1;
  }
  return blocks.join('\n');
}

it('W91: lifts Toast above visible Xiaozhu capsule and form dock on desktop/tablet/mobile while bounding max-height', () => {
  const componentsCss = fs.readFileSync(path.resolve(__dirname, '../../styles/mist/components.css'), 'utf8');
  const patternsCss = fs.readFileSync(path.resolve(__dirname, '../../styles/mist/patterns.css'), 'utf8');

  // Toast caps height with 100vh fallback before 100dvh, aligns flex-start with auto block margin for safe overflow scrolling
  const toastRule = componentsCss.match(/\.mist-toast\s*\{([^}]*)\}/)?.[1] ?? '';
  expect(toastRule).toContain('align-items: flex-start;');
  expect(toastRule).toContain('overflow-y: auto;');
  const vhIdx = toastRule.indexOf('max-height: min(40vh, calc(100vh - 120px));');
  const dvhIdx = toastRule.indexOf('max-height: min(40vh, calc(100dvh - 120px));');
  expect(vhIdx).toBeGreaterThan(-1);
  expect(dvhIdx).toBeGreaterThan(vhIdx);
  expect(componentsCss).toContain('.mist-toast > * { margin-block: auto; }');
  expect(componentsCss).toContain('.mist-toast > span { min-width: 0; overflow-wrap: anywhere; }');
  expect(componentsCss).toContain('.mist-toast > svg { flex: none; }');

  // Scoped @media (min-width: 761px): dodge visible capsule (excluding hidden palette state) & form dock
  const min761 = extractMediaBlocks(patternsCss, '(min-width: 761px)');
  const desktopFormDockCapsuleRule = '.mist-root:has(.mist-form-dock:not(:empty)) > .mist-ai-capsule { bottom: calc(var(--mist-form-footer-height, 76px) + 20px); }';
  expect(min761).toContain(desktopFormDockCapsuleRule);
  // Ensure the unscoped top-level file does not leak the desktop form-dock capsule rule into <=760px mobile
  const strippedTopLevel = patternsCss.replace(desktopFormDockCapsuleRule, '');
  expect(strippedTopLevel).not.toContain(desktopFormDockCapsuleRule);
  expect(patternsCss).not.toMatch(/^\.mist-root:has\(\.mist-form-dock:not\(:empty\)\)\s*>\s*\.mist-ai-capsule\s*\{/m);
  expect(min761).toContain('.mist-root:has(> .mist-ai-capsule):not(:has(> .mist-palette)) > .mist-toast-region > .mist-toast { bottom: calc(var(--mist-form-footer-height, 0px) + 76px + env(safe-area-inset-bottom)); }');
  expect(min761).toContain('.mist-root:has(.mist-form-dock:not(:empty)):has(> .mist-ai-capsule):not(:has(> .mist-palette)) > .mist-toast-region > .mist-toast { bottom: calc(var(--mist-form-footer-height, 76px) + 76px + env(safe-area-inset-bottom)); }');
  expect(min761).toContain('.mist-root:has(.mist-form-dock:not(:empty)) > .mist-toast-region > .mist-toast { bottom: calc(var(--mist-form-footer-height, 76px) + 20px); }');

  // Scoped @media (max-width: 820px) and (min-width: 761px): lg drawer pushes capsule to bottom: 84px
  const tablet820 = extractMediaBlocks(patternsCss, '(max-width: 820px) and (min-width: 761px)');
  expect(tablet820).toContain('.mist-root:has(> .mist-drawer[data-size="lg"]):has(> .mist-ai-capsule):not(:has(> .mist-palette)) > .mist-toast-region > .mist-toast { bottom: calc(140px + env(safe-area-inset-bottom)); }');

  // Scoped @media (max-width: 760px): form-dock excludes drawer so drawer capsule stays pinned at 80px and Toast at 132px
  const mobile760 = extractMediaBlocks(patternsCss, '(max-width: 760px)');
  expect(mobile760).toContain('.mist-root:has(> .mist-drawer) .mist-ai-capsule { bottom: calc(80px + env(safe-area-inset-bottom)); }');
  expect(mobile760).toContain('.mist-root:has(.mist-form-dock:not(:empty)):not(:has(> .mist-drawer)) > .mist-ai-capsule { bottom: calc(var(--mist-form-footer-height, 72px) + 12px + env(safe-area-inset-bottom)); }');
  expect(mobile760).toContain('.mist-root:has(> .mist-ai-capsule):not(:has(> .mist-palette, > .mist-drawer)) > .mist-toast-region > .mist-toast { bottom: calc(var(--mist-form-footer-height, 0px) + 68px + env(safe-area-inset-bottom)); }');
  expect(mobile760).toContain('.mist-root:has(.mist-form-dock:not(:empty)):has(> .mist-ai-capsule):not(:has(> .mist-palette, > .mist-drawer)) > .mist-toast-region > .mist-toast { bottom: calc(var(--mist-form-footer-height, 72px) + 68px + env(safe-area-inset-bottom)); }');
  expect(mobile760).toContain('.mist-root:has(> .mist-drawer):has(> .mist-ai-capsule):not(:has(> .mist-palette)) > .mist-toast-region > .mist-toast { bottom: calc(132px + env(safe-area-inset-bottom)); }');
});

it('W91: lifts .mist-shell-notices clear of visible .mist-ai-capsule (>=12px gap) even when Dialog or Drawer is open', () => {
  const componentsCss = fs.readFileSync(path.resolve(__dirname, '../../styles/mist/components.css'), 'utf8');
  const patternsCss = fs.readFileSync(path.resolve(__dirname, '../../styles/mist/patterns.css'), 'utf8');
  const tokensCss = fs.readFileSync(path.resolve(__dirname, '../../styles/mist/tokens.css'), 'utf8');

  // Verify numeric gap geometry on desktop: shell-notices bottom (inside canvas) vs capsule top
  const canvasInsetMatch = tokensCss.match(/--mist-canvas-inset:\s*(\d+)px;/);
  const capsuleBottomMatch = componentsCss.match(/\.mist-ai-capsule\s*\{[^}]*bottom:\s*(?:calc\()?(\d+)px(?:\s*\+\s*env\(safe-area-inset-bottom(?:,\s*0px)?\)\))?;/);
  const capsuleHeightMatch = componentsCss.match(/\.mist-ai-capsule\s*\{[^}]*height:\s*(\d+)px;/);
  const noticeOffsetMatch = patternsCss.match(
    /\.mist-root:has\(> \.mist-ai-capsule\):not\(:has\(> \.mist-palette, > \.mist-drawer\)\) \.mist-shell-notices\s*\{\s*bottom:\s*calc\(var\(--mist-form-footer-height,\s*0px\)\s*\+\s*(\d+)px\);/,
  );
  expect(canvasInsetMatch).not.toBeNull();
  expect(capsuleBottomMatch).not.toBeNull();
  expect(capsuleHeightMatch).not.toBeNull();
  expect(noticeOffsetMatch).not.toBeNull();

  const canvasInset = Number(canvasInsetMatch![1]);
  const capsuleTop = Number(capsuleBottomMatch![1]) + Number(capsuleHeightMatch![1]);
  const noticeBottomInCanvas = Number(noticeOffsetMatch![1]);
  const noticeBottomInViewport = noticeBottomInCanvas + canvasInset;
  expect(noticeBottomInCanvas - capsuleTop).toBeGreaterThanOrEqual(12);
  expect(noticeBottomInViewport - capsuleTop).toBeGreaterThanOrEqual(12);

  // Must NOT exclude .mist-dialog (which keeps capsule visible and raises shell-notices z-index to 42 > 41)
  expect(patternsCss).not.toContain('.mist-root:has(> .mist-ai-capsule):not(:has(> .mist-drawer, > .mist-dialog)) .mist-shell-notices');
  // Scoped desktop drawer breakpoints (md >=1081px, lg >=1241px, xl >=1441px) must lift shell-notices without stretching narrower top-docked notices
  const min1081 = extractMediaBlocks(patternsCss, '(min-width: 1081px)');
  const min1241 = extractMediaBlocks(patternsCss, '(min-width: 1241px)');
  const min1441 = extractMediaBlocks(patternsCss, '(min-width: 1441px)');
  const max1080 = extractMediaBlocks(patternsCss, '(max-width: 1080px)');
  const max1240 = extractMediaBlocks(patternsCss, '(max-width: 1240px)');
  const max1440 = extractMediaBlocks(patternsCss, '(max-width: 1440px)');
  const tablet1020 = extractMediaBlocks(patternsCss, '(max-width: 1020px) and (min-width: 761px)');
  expect(min1081).toContain('.mist-root:has(> .mist-drawer):not(:has(> .mist-drawer[data-size="lg"], > .mist-drawer[data-size="xl"])):has(> .mist-ai-capsule):not(:has(> .mist-palette)) .mist-shell-notices { bottom: calc(var(--mist-form-footer-height, 0px) + 76px); }');
  expect(min1241).toContain('.mist-root:has(> .mist-drawer[data-size="lg"]):has(> .mist-ai-capsule):not(:has(> .mist-palette)) .mist-shell-notices { bottom: calc(var(--mist-form-footer-height, 0px) + 76px); }');
  // W164: tablet transition breakpoints lift shell-notices above drawer overlay (+3) and below drawer header/close (74px)
  expect(max1080).toContain('.mist-root:has(> .mist-drawer) .mist-shell-notices { z-index: calc(var(--mist-z-overlay) + 4); right: 24px; top: calc(env(safe-area-inset-top, 0px) + 74px); bottom: auto; }');
  expect(max1240).toContain('.mist-root:has(> .mist-drawer[data-size="lg"]) .mist-shell-notices { z-index: calc(var(--mist-z-overlay) + 4); right: 24px; top: calc(env(safe-area-inset-top, 0px) + 74px); bottom: auto; }');
  expect(max1440).toContain('.mist-root:has(> .mist-drawer[data-size="xl"]) .mist-shell-notices { z-index: calc(var(--mist-z-overlay) + 4); right: 24px; top: calc(env(safe-area-inset-top, 0px) + 74px); bottom: auto; }');
  expect(min1441).toContain('.mist-root:has(> .mist-drawer[data-size="xl"]):has(> .mist-ai-capsule):not(:has(> .mist-palette)) .mist-shell-notices { bottom: calc(var(--mist-form-footer-height, 0px) + 76px); }');
  expect(tablet1020).toContain('.mist-root:has(> .mist-drawer[data-size="xl"]) .mist-ai-capsule { right: 20px; bottom: 84px; }');
  expect(tablet1020).toContain('.mist-root:has(> .mist-drawer[data-size="xl"]):has(> .mist-ai-capsule):not(:has(> .mist-palette)) > .mist-toast-region > .mist-toast { bottom: calc(140px + env(safe-area-inset-bottom)); }');
  expect(patternsCss).toContain('.mist-root:has(> .mist-drawer[data-size="xl"]) .mist-shell-notices { right: 794px; }');
  expect(patternsCss).toContain('.mist-root:has(> .mist-drawer[data-size="xl"]) .mist-ai-capsule { right: 794px; }');
  // Scoped mobile (<=760px) normal/dialog & form-dock states keep shell-notices >=12px above mobile capsule (12px + 40px = 52px)
  const mobile760 = extractMediaBlocks(patternsCss, '(max-width: 760px)');
  expect(mobile760).toContain('.mist-root:has(> .mist-ai-capsule):not(:has(> .mist-palette, > .mist-drawer)) .mist-shell-notices { bottom: calc(var(--mist-form-footer-height, 0px) + 68px + env(safe-area-inset-bottom)); }');
  expect(mobile760).toContain('.mist-root:has(.mist-form-dock:not(:empty)):has(> .mist-ai-capsule):not(:has(> .mist-palette, > .mist-drawer)) .mist-shell-notices { bottom: calc(var(--mist-form-footer-height, 72px) + 68px + env(safe-area-inset-bottom)); }');
  // W163: mobile drawer lifts shell-notices above drawer overlay (+3) and below drawer header/close (74px)
  expect(mobile760).toContain('.mist-root:has(> .mist-drawer) .mist-shell-notices { z-index: calc(var(--mist-z-overlay) + 4); top: calc(env(safe-area-inset-top, 0px) + 74px); bottom: auto; right: calc(12px + env(safe-area-inset-right)); left: calc(12px + env(safe-area-inset-left)); }');
  expect(mobile760).toContain('.mist-root:has(> .mist-drawer[data-size="lg"]) .mist-shell-notices { z-index: calc(var(--mist-z-overlay) + 4); top: calc(env(safe-area-inset-top, 0px) + 74px); bottom: auto; right: calc(12px + env(safe-area-inset-right)); left: calc(12px + env(safe-area-inset-left)); }');
  expect(mobile760).toContain('.mist-root:has(> .mist-drawer[data-size="xl"]) .mist-shell-notices { z-index: calc(var(--mist-z-overlay) + 4); top: calc(env(safe-area-inset-top, 0px) + 74px); bottom: auto; right: calc(12px + env(safe-area-inset-right)); left: calc(12px + env(safe-area-inset-left)); }');
  // W163: comparison missing-value cell uses readable --mist-ink-3 contrast token
  expect(patternsCss).toContain('.mist-cmp td[data-missing] { color: var(--mist-ink-3); }');
  expect(patternsCss).not.toContain('.mist-cmp td[data-missing] { color: var(--mist-ink-4); }');
  // W163: season timeline adapts cleanly below 640px without squeezing or overflowing
  const mobile640 = extractMediaBlocks(patternsCss, '(max-width: 640px)');
  expect(mobile640).toContain('.mist-season-timeline { overflow-x: auto; -webkit-overflow-scrolling: touch; }');
  expect(mobile640).toContain('.mist-season-axis { margin-left: 0; min-width: 280px; }');
  expect(mobile640).toContain('.mist-season-row { grid-template-columns: minmax(0, 1fr); gap: 4px; min-width: 280px; }');
  expect(mobile640).toContain('.mist-season-label { flex-direction: row; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; padding-left: 0; }');
});

it('W127: translates static CommandPalette items in en-US while keeping preserveLabel/preserveHint business records verbatim and translating group headers', async () => {
  await act(async () => {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
  });
  try {
    const items = [
      { id: 'go-orders', group: '跳转', label: '订单管理', run: vi.fn() },
      { id: 'new-order', group: '操作', label: '新建订单', run: vi.fn() },
      { id: 'rec-1', group: '客户', label: '金额无效', hint: '财务报表金额无效', preserveLabel: true, preserveHint: true, run: vi.fn() },
      { id: 'rec-2', group: '客户', label: '财务报表金额无效', hint: '确认关闭', preserveLabel: true, preserveHint: true, run: vi.fn() },
      { id: 'rec-3', group: '客户', label: '确认关闭', hint: '订单管理', preserveLabel: true, preserveHint: true, run: vi.fn() },
    ];
    const host = render(<MistRoot><CommandPalette open onClose={vi.fn()} items={items} /></MistRoot>);
    const options = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="option"]')).map(el => el.textContent);
    expect(options).toContain('Orders');
    expect(options).toContain('New order');
    expect(options).toContain('金额无效财务报表金额无效');
    expect(options).toContain('财务报表金额无效确认关闭');
    expect(options).toContain('确认关闭订单管理');
    expect(host.textContent).not.toContain('Invalid financial report amount');

    // Group headers remain translated via uiText.
    const groups = Array.from(host.querySelectorAll('.mist-palette-grp > small')).map(el => el.textContent);
    expect(groups).not.toContain('客户');
    expect(groups).not.toContain('跳转');
    expect(groups).not.toContain('操作');

    // data-ai-guide-options respects preserveLabel.
    const input = host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const guideOptions = JSON.parse(input.getAttribute('data-ai-guide-options') || '[]') as string[];
    expect(guideOptions).toEqual(expect.arrayContaining(['Orders', 'New order', '金额无效', '财务报表金额无效', '确认关闭']));
    expect(guideOptions).not.toContain('Invalid financial report amount');

    // Searching by translated text must NOT match preserved business records.
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Invalid financial report amount');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(host.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(host.textContent).toContain('No matching results');

    // Searching by original verbatim business name matches cleanly.
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '财务报表金额无效');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const matched = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="option"]')).map(el => el.textContent);
    expect(matched).toEqual(['财务报表金额无效确认关闭', '金额无效财务报表金额无效']);
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W129: translates static Dropdown label and options in en-US while keeping preserveLabel business text verbatim', async () => {
  await act(async () => {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
  });
  try {
    const host = render(
      <MistRoot>
        <Dropdown
          label="供应商"
          value="sup-1"
          options={[
            { value: 'all', label: '全部' },
            { value: 'sup-1', label: '确认关闭', preserveLabel: true },
            { value: 'sup-2', label: '财务报表', preserveLabel: true },
          ]}
          onChange={vi.fn()}
        />
      </MistRoot>,
    );
    const trigger = host.querySelector<HTMLButtonElement>('button.mist-chip')!;
    expect(trigger.querySelector('b')?.textContent).toBe('确认关闭');
    expect(trigger.textContent).not.toContain('供应商');
    expect(trigger.getAttribute('data-ai-guide-value')).toBe('确认关闭');
    expect(JSON.parse(trigger.getAttribute('data-ai-guide-options') || '[]')).toEqual(['All', '确认关闭', '财务报表']);
    click(trigger);
    const menuItems = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')).map(el => el.textContent);
    expect(menuItems).toEqual(['All', '确认关闭', '财务报表']);
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W156 Pack3: covers opacity:0 tooltip check, disabled opener focus fallback, Dropdown empty/right-click guards, ActionMenu Home/End + aria-controls, CommandPalette empty status role, and Toast Escape dismissal', () => {
  // 1. Tooltip with opacity:0 must not block Escape on Dialog
  const onClose = vi.fn();
  const tipHost = render(
    <MistRoot>
      <div className="mist-tip" style={{ opacity: '0' }}>隐藏提示</div>
      <Dialog open onClose={onClose} title="弹窗"><input aria-label="输入" /></Dialog>
    </MistRoot>,
  );
  key(tipHost.querySelector('[aria-label="输入"]')!, 'Escape');
  expect(onClose).toHaveBeenCalledTimes(1);
  cleanups.pop()!();

  // 2. Disabled opener in parent modal falls back to parent modal focusable element without throwing
  function Nested() {
    const [child, setChild] = React.useState(false);
    const [disableOpener, setDisableOpener] = React.useState(false);
    return (
      <MistRoot>
        <Dialog open onClose={() => {}} title="父弹窗">
          <button type="button" disabled={disableOpener} onClick={() => { setChild(true); setDisableOpener(true); }}>打开子窗</button>
          <Dialog open={child} onClose={() => setChild(false)} title="子弹窗">
            <input aria-label="子输入" />
          </Dialog>
        </Dialog>
      </MistRoot>
    );
  }
  const nestedHost = render(<Nested />);
  const parentCloseBtn = nestedHost.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!;
  const openChildBtn = Array.from(nestedHost.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === '打开子窗')!;
  act(() => openChildBtn.focus());
  click(openChildBtn);
  expect(openChildBtn.disabled).toBe(true);
  expect(() => key(document.activeElement!, 'Escape')).not.toThrow();
  expect(nestedHost.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(document.activeElement).toBe(parentCloseBtn);
  cleanups.pop()!();

  // 3. Dropdown: tabIndex=-1 handles Escape even with empty options; non-primary pointerdown does not close
  const emptyDdHost = render(<MistRoot><Dropdown label="筛选" value="" options={[]} onChange={() => {}} /></MistRoot>);
  const emptyDdTrigger = emptyDdHost.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
  click(emptyDdTrigger);
  const emptyDdMenu = emptyDdHost.querySelector<HTMLElement>('[role="menu"]')!;
  expect(emptyDdMenu.tabIndex).toBe(-1);
  expect(document.activeElement).toBe(emptyDdMenu);
  act(() => { document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 2 })); });
  expect(emptyDdHost.querySelector('[role="menu"]')).not.toBeNull();
  key(emptyDdMenu, 'Escape');
  expect(emptyDdHost.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(emptyDdTrigger);
  cleanups.pop()!();

  // 4. ActionMenu: aria-controls links trigger to menu id; Home/End navigate items
  const amHost = render(
    <MistRoot>
      <ActionMenu
        label="更多"
        icon={MoreHorizontal}
        items={[
          { label: '第一项', onSelect: () => {} },
          { label: '第二项', onSelect: () => {} },
          { label: '第三项', onSelect: () => {} },
        ]}
      />
    </MistRoot>,
  );
  const amTrigger = amHost.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
  expect(amTrigger.getAttribute('aria-controls')).toBeNull();
  click(amTrigger);
  const amMenu = amHost.querySelector<HTMLElement>('[role="menu"]')!;
  expect(amTrigger.getAttribute('aria-controls')).toBe(amMenu.id);
  key(document.activeElement!, 'End');
  expect(document.activeElement?.textContent).toBe('第三项');
  key(document.activeElement!, 'Home');
  expect(document.activeElement?.textContent).toBe('第一项');
  cleanups.pop()!();

  // 5. CommandPalette: empty result EmptyState wrapped in role="status" outside role="listbox"
  const cpHost = render(<MistRoot><CommandPalette open onClose={() => {}} items={[]} /></MistRoot>);
  expect(cpHost.querySelector('[role="listbox"] [role="status"]')).toBeNull();
  const emptyStatus = cpHost.querySelector('[role="status"]');
  expect(emptyStatus?.textContent).toContain('未找到匹配结果');
  cleanups.pop()!();

  // 6. ToastProvider: Escape dismisses active toast when idle, does not dismiss behind open Dialog
  function ToastDemo() {
    const toast = useToast();
    const [dialogOpen, setDialogOpen] = React.useState(false);
    return (
      <>
        <button type="button" onClick={() => toast('已保存')}>显示提示</button>
        <button type="button" onClick={() => setDialogOpen(true)}>打开弹窗</button>
        <Dialog open={dialogOpen} onClose={() => setDialogOpen(false)} title="编辑"><input aria-label="字段" /></Dialog>
      </>
    );
  }
  const toastHost = render(<MistRoot><ToastProvider><ToastDemo /></ToastProvider></MistRoot>);
  const [showToastBtn, openDlgBtn] = toastHost.querySelectorAll<HTMLButtonElement>('button');
  click(showToastBtn);
  expect(toastHost.querySelector('.mist-toast')).not.toBeNull();
  key(document.body, 'Escape');
  expect(toastHost.querySelector('.mist-toast')).toBeNull();

  // Focused toast also dismisses on Escape
  click(showToastBtn);
  const focusedToast = toastHost.querySelector<HTMLElement>('.mist-toast')!;
  act(() => focusedToast.focus());
  key(focusedToast, 'Escape');
  expect(toastHost.querySelector('.mist-toast')).toBeNull();

  // Toast stays when Dialog intercepts Escape
  click(showToastBtn);
  click(openDlgBtn);
  expect(toastHost.querySelector('.mist-toast')).not.toBeNull();
  key(document.activeElement!, 'Escape');
  expect(toastHost.querySelector('[role="dialog"]')).toBeNull();
  expect(toastHost.querySelector('.mist-toast')).not.toBeNull();
  // Next Escape (with no modal open) dismisses the toast
  key(document.activeElement!, 'Escape');
  expect(toastHost.querySelector('.mist-toast')).toBeNull();
});

it('W156 Pack3 fix: restores focus to opacity:0 native checkbox, rejects aria-hidden opener, ignores static listbox on toast Escape, blocks fixed listbox, and guards same-frame double Escape', () => {
  // 1. Overlaid opacity:0 native checkbox inside .mist-check MUST receive restored focus on Dialog close
  function OpacityCheckboxDialog() {
    const [open, setOpen] = React.useState(false);
    return (
      <MistRoot>
        <label className="mist-check">
          <input type="checkbox" style={{ opacity: '0' }} onChange={() => setOpen(true)} />
          <span>同意</span>
        </label>
        <Dialog open={open} onClose={() => setOpen(false)} title="确认"><input aria-label="备注" /></Dialog>
      </MistRoot>
    );
  }
  const cbHost = render(<OpacityCheckboxDialog />);
  const cb = cbHost.querySelector<HTMLInputElement>('.mist-check input')!;
  act(() => cb.focus());
  click(cb);
  expect(cbHost.querySelector('[role="dialog"]')).not.toBeNull();
  key(document.activeElement!, 'Escape');
  expect(cbHost.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(cb);
  cleanups.pop()!();

  // 2. Opener inside [aria-hidden="true"] subtree is rejected and falls back to parent modal
  function AriaHiddenOpener() {
    const [child, setChild] = React.useState(false);
    const [hideOpener, setHideOpener] = React.useState(false);
    return (
      <MistRoot>
        <Dialog open onClose={() => {}} title="父窗">
          <div aria-hidden={hideOpener ? 'true' : undefined}>
            <button type="button" onClick={() => { setHideOpener(true); setChild(true); }}>隐藏触发器</button>
          </div>
          <Dialog open={child} onClose={() => setChild(false)} title="子窗">
            <input aria-label="子字段" />
          </Dialog>
        </Dialog>
      </MistRoot>
    );
  }
  const ahHost = render(<AriaHiddenOpener />);
  const parentClose = ahHost.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!;
  const hiddenBtn = Array.from(ahHost.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === '隐藏触发器')!;
  act(() => hiddenBtn.focus());
  click(hiddenBtn);
  key(document.activeElement!, 'Escape');
  expect(ahHost.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(document.activeElement).toBe(parentClose);
  cleanups.pop()!();

  // 3. Static inline listbox (.mist-register-results[role="listbox"]) must NOT block toast Escape; fixed listbox MUST block
  function ToastWithListboxes() {
    const toast = useToast();
    const [fixedOpen, setFixedOpen] = React.useState(false);
    return (
      <>
        <div className="mist-register-results" role="listbox" aria-label="静态列表" />
        {fixedOpen && <div role="listbox" aria-label="浮层列表" style={{ position: 'fixed' }} />}
        <button type="button" onClick={() => toast('已保存')}>提示</button>
        <button type="button" onClick={() => setFixedOpen(v => !v)}>切换浮层</button>
      </>
    );
  }
  const wrappedHost = render(<MistRoot><ToastProvider><ToastWithListboxes /></ToastProvider></MistRoot>);
  const [btnShow, btnToggle] = wrappedHost.querySelectorAll<HTMLButtonElement>('button');
  click(btnShow);
  expect(wrappedHost.querySelector('.mist-toast')).not.toBeNull();
  // First Escape closes toast despite static listbox; second same-frame Escape is NOT swallowed (defaultPrevented === false)
  const esc1 = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  const esc2 = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  act(() => {
    document.body.dispatchEvent(esc1);
    document.body.dispatchEvent(esc2);
  });
  expect(esc1.defaultPrevented).toBe(true);
  expect(esc2.defaultPrevented).toBe(false);
  expect(wrappedHost.querySelector('.mist-toast')).toBeNull();

  // Floating position:fixed listbox blocks Escape from dismissing toast
  click(btnShow);
  click(btnToggle);
  const escBlocked = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  act(() => { document.body.dispatchEvent(escBlocked); });
  expect(escBlocked.defaultPrevented).toBe(false);
  expect(wrappedHost.querySelector('.mist-toast')).not.toBeNull();
});

it('W169: guards non-portal floating menus inside Dialog, allows Esc on Dialog over CommandPalette, and closes menus on outside primary/undefined-button pointerdown', () => {
  // (a) Non-portal floating menu inside Dialog blocks Escape from closing the outer Dialog
  const closeOuter = vi.fn();
  const nestedMenuHost = render(
    <MistRoot>
      <Dialog open onClose={closeOuter} title="外层弹窗">
        <button type="button">输入</button>
        <div className="mist-menu" role="menu" aria-label="内嵌浮动菜单" style={{ position: 'fixed', top: 10, left: 10 }}>
          <button type="button" role="menuitem">项</button>
        </div>
      </Dialog>
    </MistRoot>,
  );
  key(nestedMenuHost.querySelector('[role="dialog"] button')!, 'Escape');
  expect(closeOuter).not.toHaveBeenCalled();
  cleanups.pop()!();

  // (b) Dialog stacked over CommandPalette closes ONLY top Dialog on Escape (lower .mist-palette does not deadlock)
  const closePalette = vi.fn();
  const closeTopDialog = vi.fn();
  const stackedHost = render(
    <MistRoot>
      <CommandPalette open onClose={closePalette} items={[{ id: 'a', group: '常用', label: '首页', run: () => {} }]} />
      <Dialog open onClose={closeTopDialog} title="顶层确认">
        <input aria-label="备注" />
      </Dialog>
    </MistRoot>,
  );
  expect(stackedHost.querySelectorAll('[role="dialog"][aria-modal="true"]')).toHaveLength(2);
  key(stackedHost.querySelector('[aria-label="备注"]')!, 'Escape');
  expect(closeTopDialog).toHaveBeenCalledTimes(1);
  expect(closePalette).not.toHaveBeenCalled();
  cleanups.pop()!();

  // (c) Dropdown & ActionMenu close on outside pointerdown with button=0 and plain Event('pointerdown') (button=undefined), ignore button=2
  const ddHost = render(<MistRoot><Dropdown label="状态" value="a" options={[{ value: 'a', label: '甲' }]} onChange={() => {}} /></MistRoot>);
  click(ddHost.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!);
  expect(ddHost.querySelector('[role="menu"]')).not.toBeNull();
  act(() => { document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 2 })); });
  expect(ddHost.querySelector('[role="menu"]')).not.toBeNull();
  act(() => { document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); });
  expect(ddHost.querySelector('[role="menu"]')).toBeNull();
  click(ddHost.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!);
  expect(ddHost.querySelector('[role="menu"]')).not.toBeNull();
  act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
  expect(ddHost.querySelector('[role="menu"]')).toBeNull();
  cleanups.pop()!();

  const amHost = render(<MistRoot><ActionMenu label="更多" icon={MoreHorizontal} items={[{ label: '编辑', onSelect: () => {} }]} /></MistRoot>);
  click(amHost.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!);
  expect(amHost.querySelector('[role="menu"]')).not.toBeNull();
  act(() => { document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 2 })); });
  expect(amHost.querySelector('[role="menu"]')).not.toBeNull();
  act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
  expect(amHost.querySelector('[role="menu"]')).toBeNull();
  cleanups.pop()!();
});

it('W5-B: supports Dialog/Drawer preserveTitle, 100dvh dropdown maxHeight with fallback, and dual-viewport CSS guards', async () => {
  const { ensureEnglishCatalogue, setInterfaceLanguage } = await import('../../services/interfaceLanguage');
  await ensureEnglishCatalogue();
  setInterfaceLanguage('en-US');
  const origCSS = globalThis.CSS;
  try {
    const h = render(
      <MistRoot>
        <Dialog open onClose={() => {}} title="审批" preserveTitle>
          <span>body</span>
        </Dialog>
        <Drawer open onClose={() => {}} title="审批" preserveTitle>
          <span>drawer</span>
        </Drawer>
      </MistRoot>,
    );
    expect(h.querySelector('.mist-dialog .mist-h2')?.textContent).toBe('审批');
    expect(h.querySelector('.mist-drawer-h b')?.textContent).toBe('审批');
    cleanups.pop()!();

    // Dropdown maxHeight uses 100dvh when supported and falls back to 100vh when unsupported or CSS is unavailable
    Object.defineProperty(globalThis, 'CSS', {
      configurable: true,
      value: { supports: (_prop: string, val: string) => val === '100dvh' || val === '100vh' },
    });
    const ddHost = render(<MistRoot><Dropdown label="状态" value="a" options={[{ value: 'a', label: '甲' }]} onChange={() => {}} /></MistRoot>);
    click(ddHost.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!);
    expect(ddHost.querySelector<HTMLElement>('[role="menu"]')?.style.maxHeight).toBe('calc(100dvh - 16px)');
    cleanups.pop()!();

    Object.defineProperty(globalThis, 'CSS', {
      configurable: true,
      value: { supports: (_prop: string, val: string) => val === '100vh' },
    });
    const ddFallbackHost = render(<MistRoot><Dropdown label="状态" value="a" options={[{ value: 'a', label: '甲' }]} onChange={() => {}} /></MistRoot>);
    click(ddFallbackHost.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!);
    expect(ddFallbackHost.querySelector<HTMLElement>('[role="menu"]')?.style.maxHeight).toBe('calc(100vh - 16px)');
    cleanups.pop()!();

    Object.defineProperty(globalThis, 'CSS', { configurable: true, value: undefined });
    const ddNoCssHost = render(<MistRoot><Dropdown label="状态" value="a" options={[{ value: 'a', label: '甲' }]} onChange={() => {}} /></MistRoot>);
    click(ddNoCssHost.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!);
    expect(ddNoCssHost.querySelector<HTMLElement>('[role="menu"]')?.style.maxHeight).toBe('calc(100vh - 16px)');
    cleanups.pop()!();

    // Verify dual-viewport CSS rules
    const componentsCss = fs.readFileSync(path.resolve(__dirname, '../../styles/mist/components.css'), 'utf8');
    const patternsCss = fs.readFileSync(path.resolve(__dirname, '../../styles/mist/patterns.css'), 'utf8');
    expect(componentsCss).toContain('.mist-card > :where(.mist-banner, .mist-status-line, p.mist-note)');
    expect(componentsCss).toMatch(/\.mist-banner\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(componentsCss).toMatch(/\.mist-banner\s*>\s*div\s*\{[^}]*flex:\s*1 1 200px/);
    expect(componentsCss).toMatch(/\.mist-banner \.mist-banner-act\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(patternsCss).toMatch(/\.mist-shell-notice \.mist-banner\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(patternsCss).toContain(':where(.mist-banner, .mist-status-line)');
    expect(patternsCss).toContain('.mist-col, .mist-empty');
    expect(patternsCss).toContain('grid-template-columns: 44px minmax(0, 1fr);');
    expect(patternsCss).toContain('top: calc(14px + env(safe-area-inset-top, 0px));');
    expect(patternsCss).toContain('height: 100dvh;');
    expect(patternsCss).toContain('.mist-xz-banner { padding: 4px 14px 0; }');
    expect(patternsCss).toMatch(/\.mist-chat-pick-t span\s*\{[^}]*overflow-wrap:\s*anywhere/);
  } finally {
    Object.defineProperty(globalThis, 'CSS', { configurable: true, value: origCSS });
    setInterfaceLanguage('zh-CN');
  }
});

it('W6-C: floats Xiaozhu above Dialog/Drawer (+3) and below Menu (+4), with CommandPalette demotion (-1) and responsive CSS guards', () => {
  const componentsCss = fs.readFileSync(path.resolve(__dirname, '../../styles/mist/components.css'), 'utf8');
  const patternsCss = fs.readFileSync(path.resolve(__dirname, '../../styles/mist/patterns.css'), 'utf8');

  expect(componentsCss).toMatch(/\.mist-drawer\s*\{[^}]*z-index:\s*calc\(var\(--mist-z-overlay\)\s*\+\s*2\)/);
  expect(componentsCss).toMatch(/\.mist-dialog\s*\{[^}]*z-index:\s*calc\(var\(--mist-z-overlay\)\s*\+\s*2\)/);
  expect(componentsCss).toMatch(/\.mist-ai-float\s*\{[^}]*z-index:\s*calc\(var\(--mist-z-overlay\)\s*\+\s*3\)/);
  expect(componentsCss).toMatch(/\.mist-ai-capsule\s*\{[^}]*z-index:\s*calc\(var\(--mist-z-overlay\)\s*\+\s*3\)/);
  expect(componentsCss).toMatch(/\.mist-menu\s*\{[^}]*z-index:\s*calc\(var\(--mist-z-overlay\)\s*\+\s*4\)/);
  expect(componentsCss).toMatch(/\.mist-tip\s*\{[^}]*z-index:\s*calc\(var\(--mist-z-overlay(?:,\s*40)?\)\s*\+\s*13\)/);

  expect(patternsCss).toMatch(/\.mist-palette\)[^}]*\.mist-ai-float\s*\{[^}]*z-index:\s*calc\(var\(--mist-z-overlay\)\s*-\s*1\)/);
  expect(patternsCss).toMatch(/\.mist-palette\)[^}]*\.mist-ai-capsule\s*\{[^}]*z-index:\s*calc\(var\(--mist-z-overlay\)\s*-\s*1\)/);
  expect(patternsCss).toContain('.mist-detail > .mist-detail-rail { grid-column: 1 / -1; display: grid !important; grid-template-columns: repeat(2, minmax(0, 1fr)); }');
  expect(patternsCss).toContain('.mist-detail { grid-template-columns: minmax(0, 1fr); }');
  expect(patternsCss).toContain('.mist-top-actions { gap: 4px; }');
  expect(patternsCss).toMatch(/@media\(max-width:760px\)\s*\{[\s\S]*?\.mist-avatar-editor\s*\{\s*display:\s*flex;\s*flex-direction:\s*column;/);
});

it('W6-C: modal focus trap exempts .mist-ui-agent-bar and .mist-ai-takeover-dock while still trapping outside controls', () => {
  const host = render(
    <MistRoot>
      <Dialog open onClose={() => {}} title="合同确认">
        <button>弹窗内按钮</button>
      </Dialog>
      <div className="mist-ui-agent-bar">
        <button type="button">暂停协同</button>
      </div>
      <div className="mist-ai-takeover-dock">
        <button type="button">恢复小竹</button>
      </div>
      <button type="button">普通外部按钮</button>
    </MistRoot>,
  );

  const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
  const agentBtn = host.querySelector<HTMLButtonElement>('.mist-ui-agent-bar button')!;
  const takeoverBtn = host.querySelector<HTMLButtonElement>('.mist-ai-takeover-dock button')!;
  const outsideBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === '普通外部按钮')!;

  act(() => agentBtn.focus());
  expect(document.activeElement).toBe(agentBtn);

  act(() => takeoverBtn.focus());
  expect(document.activeElement).toBe(takeoverBtn);

  act(() => outsideBtn.focus());
  expect(dialog.contains(document.activeElement)).toBe(true);
});

it('W6-C: clamps Dialog width with safe-area insets and preserves dynamic entity text on primitives in en-US', async () => {
  const overlaysSrc = fs.readFileSync(path.resolve(__dirname, './overlays.tsx'), 'utf8');
  expect(overlaysSrc).toContain("min(${width}px, calc(92vw - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)))");

  await ensureEnglishCatalogue();
  setInterfaceLanguage('en-US');
  try {
    const h = render(
      <MistRoot>
        <MistTopbar
          crumbs={[
            { label: '审批', onClick: () => {} },
            { label: '审批', mono: true },
            { label: '审批', preserveLabel: true },
          ]}
        />
        <Dialog open onClose={() => {}} width={760} title="审批" preserveTitle description="审批" preserveDescription>
          <EmptyState title="审批" preserveTitle description="审批" preserveDescription />
          <Switch checked={false} onChange={() => {}} label="审批" preserveLabel />
        </Dialog>
        <Drawer open onClose={() => {}} title="审批" preserveTitle sub="审批" preserveSub>
          <span>content</span>
        </Drawer>
      </MistRoot>,
    );

    const dialog = h.querySelector<HTMLElement>('.mist-dialog')!;
    const drawer = h.querySelector<HTMLElement>('.mist-drawer')!;
    const widthAttr = dialog.getAttribute('style') ?? '';
    if (widthAttr) {
      expect(widthAttr).toContain('760px');
    }
    expect(dialog.querySelector('.mist-h2')?.textContent).toBe('审批');
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toBe('审批');
    expect(drawer.querySelector('.mist-drawer-h b')?.textContent).toBe('审批');
    expect(document.getElementById(drawer.getAttribute('aria-describedby')!)?.textContent).toBe('审批');
    expect(h.querySelector('.mist-empty b')?.textContent).toBe('审批');
    expect(h.querySelector('.mist-empty span')?.textContent).toBe('审批');
    expect(h.querySelector('.mist-switch')?.textContent).toBe('审批');

    const crumbs = Array.from(h.querySelectorAll<HTMLElement>('.mist-crumbs > button, .mist-crumbs > span:not(.mist-crumb-sep), .mist-crumbs > b'));
    expect(crumbs[0]?.textContent).toBe('Approval');
    expect(crumbs[1]?.textContent).toBe('审批');
    expect(crumbs[2]?.textContent).toBe('审批');
  } finally {
    setInterfaceLanguage('zh-CN');
  }
});

it('W7-B2 P1-10: exposes non-disabled ActionMenu labels via data-ai-guide-options respecting preserveLabel and locale', async () => {
  await ensureEnglishCatalogue();
  setInterfaceLanguage('en-US');
  try {
    const h = render(
      <MistRoot>
        <ActionMenu
          label="更多操作"
          icon={MoreHorizontal}
          items={[
            { label: '查看', onSelect: vi.fn() },
            { label: '确认关闭', preserveLabel: true, onSelect: vi.fn() },
            { label: '禁用项', disabled: true, onSelect: vi.fn() } as any,
          ]}
        />
      </MistRoot>,
    );
    const trigger = h.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
    expect(trigger).not.toBeNull();
    const rawOpts = trigger.getAttribute('data-ai-guide-options');
    expect(rawOpts).not.toBeNull();
    expect(JSON.parse(rawOpts!)).toEqual(['View', '确认关闭']);
  } finally {
    setInterfaceLanguage('zh-CN');
  }
});
