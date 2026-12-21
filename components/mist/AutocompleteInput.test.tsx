// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { AutocompleteInput } from './AutocompleteInput';
import { MistRoot } from './shell';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: Array<() => void> = [];
function render(node: React.ReactNode) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(node));
  cleanups.push(() => {
    act(() => root.unmount());
    host.remove();
  });
  return host;
}

afterEach(() => {
  cleanups.splice(0).reverse().forEach(clean => clean());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it('prevents default on menu mousedown so dragging the scrollbar does not blur or close the dropdown', () => {
  const host = render(
    <MistRoot>
      <AutocompleteInput aria-label="面料" list="fabrics-scroll" />
      <datalist id="fabrics-scroll">
        <option value="cotton-100">纯棉平纹</option>
        <option value="linen-200">亚麻斜纹</option>
        <option value="wool-300">精纺羊毛</option>
      </datalist>
    </MistRoot>,
  );

  const input = host.querySelector<HTMLInputElement>('input')!;
  act(() => input.focus());

  const menu = host.querySelector<HTMLDivElement>('.mist-autocomplete-menu[role="listbox"]')!;
  expect(menu).not.toBeNull();
  expect(document.activeElement).toBe(input);

  // 直接在菜单外层触发 mousedown（模拟拖拽滚动条），必须 preventDefault 且菜单保持展开
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  act(() => {
    menu.dispatchEvent(down);
  });
  expect(down.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(input);
  expect(host.querySelector('.mist-autocomplete-menu[role="listbox"]')).not.toBeNull();

  // 点击外部仍应正常关闭菜单
  act(() => {
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
  });
  expect(host.querySelector('.mist-autocomplete-menu[role="listbox"]')).toBeNull();
});

it('ignores IME composition keydown events (isComposing, keyCode 229, Process) so Enter does not commit a suggestion', () => {
  const onChange = vi.fn();
  const onKeyDown = vi.fn();

  function Example() {
    const [value, setValue] = React.useState('');
    return (
      <MistRoot>
        <AutocompleteInput
          aria-label="客户"
          list="ime-customers"
          value={value}
          onChange={e => {
            onChange(e.target.value);
            setValue(e.target.value);
          }}
          onKeyDown={onKeyDown}
        />
        <datalist id="ime-customers">
          <option value="上海丝绸厂">上海丝绸厂</option>
          <option value="杭州纺织厂">杭州纺织厂</option>
        </datalist>
      </MistRoot>
    );
  }

  const host = render(<Example />);
  const input = host.querySelector<HTMLInputElement>('input')!;
  act(() => input.focus());

  // 键盘高亮第一项
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  });
  expect(host.querySelector('[role="option"][aria-selected="true"]')?.textContent).toBe('上海丝绸厂');
  onKeyDown.mockClear();

  // 1) isComposing: true 时按 Enter 不误选、不 preventDefault
  const composingEnter = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
  act(() => {
    input.dispatchEvent(composingEnter);
  });
  expect(composingEnter.defaultPrevented).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
  expect(onKeyDown).not.toHaveBeenCalled();
  expect(input.value).toBe('');
  expect(host.querySelector('[role="listbox"]')).not.toBeNull();

  // 2) keyCode: 229 时按 Enter 不误选
  const keyCode229Enter = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true });
  act(() => {
    input.dispatchEvent(keyCode229Enter);
  });
  expect(keyCode229Enter.defaultPrevented).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
  expect(input.value).toBe('');
  expect(host.querySelector('[role="listbox"]')).not.toBeNull();

  // 3) key: 'Process' 不误选
  const processKey = new KeyboardEvent('keydown', { key: 'Process', bubbles: true, cancelable: true });
  act(() => {
    input.dispatchEvent(processKey);
  });
  expect(processKey.defaultPrevented).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
  expect(host.querySelector('[role="listbox"]')).not.toBeNull();

  // 4) 结束组合态后正常按 Enter 才提交选中值
  const realEnter = new KeyboardEvent('keydown', { key: 'Enter', isComposing: false, bubbles: true, cancelable: true });
  act(() => {
    input.dispatchEvent(realEnter);
  });
  expect(realEnter.defaultPrevented).toBe(true);
  expect(onChange).toHaveBeenCalledExactlyOnceWith('上海丝绸厂');
  expect(input.value).toBe('上海丝绸厂');
  expect(host.querySelector('[role="listbox"]')).toBeNull();
});

it('scrolls the active option into view with block nearest during ArrowDown and ArrowUp navigation', () => {
  const scrollIntoView = vi.fn();
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = scrollIntoView;

  try {
    const items = Array.from({ length: 20 }, (_, i) => `SKU-${String(i + 1).padStart(2, '0')}`);
    const host = render(
      <MistRoot>
        <AutocompleteInput aria-label="款号" list="many-skus" />
        <datalist id="many-skus">
          {items.map(item => (
            <option key={item} value={item} />
          ))}
        </datalist>
      </MistRoot>,
    );

    const input = host.querySelector<HTMLInputElement>('input')!;
    act(() => input.focus());
    const options = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    expect(options).toHaveLength(20);
    expect(scrollIntoView).not.toHaveBeenCalled();

    // ArrowDown -> index 0
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.instances[0]).toBe(options[0]);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' });

    // ArrowDown -> index 1
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(scrollIntoView.mock.instances[1]).toBe(options[1]);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' });

    // ArrowUp -> index 0
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(3);
    expect(scrollIntoView.mock.instances[2]).toBe(options[0]);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' });

    // 聚焦重新打开后直接按 ArrowUp 跳至最后一项（超出 360px 视口底部）并滚动可见
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    act(() => {
      input.blur();
      input.focus();
    });
    scrollIntoView.mockClear();
    const reopenedOptions = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.instances[0]).toBe(reopenedOptions[19]);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' });
  } finally {
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  }
});

it('W58 P1-1: syncs datalist options after initial mount for data-ai-guide-options and marks option data-value', () => {
  const host = render(
    <MistRoot>
      <AutocompleteInput aria-label="付款条款" list="late-mounted-terms" />
      <datalist id="late-mounted-terms">
        <option value="TT30" label="T/T 30% 定金" />
        <option value="LC60" label="L/C 60 天" />
      </datalist>
    </MistRoot>,
  );
  const input = host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  // 即使 <datalist> 排在 <AutocompleteInput> 之后，首屏挂载后也应自动同步出 data-ai-guide-options
  expect(JSON.parse(input.dataset.aiGuideOptions || '[]')).toEqual(['T/T 30% 定金', 'L/C 60 天']);
  act(() => input.focus());
  const optionButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="option"]'));
  expect(optionButtons.map(b => b.dataset.value)).toEqual(['TT30', 'LC60']);
});

it('labels the listbox from the associated label instead of self-referencing input id and uses dvh maxHeight', () => {
  const host = render(
    <MistRoot>
      <label id="fabric-lbl" htmlFor="fabric-field">面料</label>
      <AutocompleteInput id="fabric-field" list="fabric-lbl-list" />
      <datalist id="fabric-lbl-list">
        <option value="silk">真丝</option>
      </datalist>
    </MistRoot>,
  );
  const input = host.querySelector<HTMLInputElement>('#fabric-field')!;
  act(() => input.focus());
  const list = host.querySelector<HTMLElement>('[role="listbox"]')!;
  expect(list.getAttribute('aria-labelledby')).toBe('fabric-lbl');
  expect(list.getAttribute('aria-labelledby')).not.toBe(input.id);
  expect(list.style.maxHeight).toContain('100dvh');
});

it('W76 P1-9: coalesces and bounds the document.body MutationObserver when datalist is absent', async () => {
  const rafQueue: FrameRequestCallback[] = [];
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;
  const getByIdSpy = vi.spyOn(document, 'getElementById');
  globalThis.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
    rafQueue.push(cb);
    return rafQueue.length;
  });
  globalThis.cancelAnimationFrame = vi.fn();
  try {
    const host = render(
      <MistRoot>
        <AutocompleteInput aria-label="缺失列表" list="missing-datalist-xyz" />
      </MistRoot>,
    );
    const input = host.querySelector<HTMLInputElement>('input')!;
    act(() => input.focus());
    getByIdSpy.mockClear();

    const noise = document.createElement('div');
    document.body.append(noise);
    for (let i = 0; i < 10; i++) {
      noise.append(document.createElement('span'));
    }
    await act(async () => { await Promise.resolve(); });
    // Burst of 10 mutations coalesced into a single scheduled rAF check
    expect(rafQueue.length).toBe(1);
    expect(getByIdSpy).not.toHaveBeenCalled();

    // Flush 30 rAF-coalesced checks; observer must disconnect after MAX_BODY_CHECKS
    for (let i = 0; i < 35; i++) {
      noise.append(document.createElement('span'));
      await act(async () => { await Promise.resolve(); });
      const cb = rafQueue.shift();
      if (cb) act(() => cb(i * 16));
    }
    const callsAfterBound = getByIdSpy.mock.calls.filter(([id]) => id === 'missing-datalist-xyz').length;
    expect(callsAfterBound).toBe(30);

    noise.append(document.createElement('span'));
    await act(async () => { await Promise.resolve(); });
    expect(rafQueue.length).toBe(0);
    noise.remove();
  } finally {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
  }
});

it('W156 Pack3: gives listbox a safe accessible name fallback when no label or aria-label is provided and reads implicit wrapping label', () => {
  const host = render(
    <MistRoot>
      <AutocompleteInput list="unlabelled-list" />
      <datalist id="unlabelled-list">
        <option value="A">甲</option>
      </datalist>
      <label className="mist-field">
        <span className="mist-field-label">港口</span>
        <AutocompleteInput list="implicit-list" />
      </label>
      <datalist id="implicit-list">
        <option value="SHA">上海港</option>
      </datalist>
    </MistRoot>,
  );
  const [unlabelled, implicit] = Array.from(host.querySelectorAll<HTMLInputElement>('input[role="combobox"]'));
  act(() => unlabelled.focus());
  const list1 = host.querySelector<HTMLElement>('[role="listbox"]')!;
  expect(list1.getAttribute('aria-label')).toBe('建议');

  act(() => { unlabelled.blur(); implicit.focus(); });
  const list2 = host.querySelector<HTMLElement>('[role="listbox"]')!;
  expect(list2.getAttribute('aria-label')).toBe('港口');
});

it('W2-B P1-3: marks default datalist AutocompleteInput with data-ai-free-text="true" and omits it when strict', () => {
  const host = render(
    <MistRoot>
      <AutocompleteInput aria-label="面料品名" list="p13-free-list" />
      <AutocompleteInput aria-label="严格选项A" list="p13-free-list" data-strict="true" />
      <AutocompleteInput aria-label="严格选项B" list="p13-free-list" data-ai-strict="true" />
      <AutocompleteInput aria-label="显式关闭自由文本" list="p13-free-list" data-ai-free-text="false" />
      <datalist id="p13-free-list">
        <option value="21S 全棉斜纹" />
      </datalist>
    </MistRoot>,
  );

  const inputs = Array.from(host.querySelectorAll<HTMLInputElement>('input[role="combobox"]'));
  expect(inputs[0].getAttribute('data-ai-free-text')).toBe('true');
  expect(inputs[1].getAttribute('data-ai-free-text')).toBeNull();
  expect(inputs[2].getAttribute('data-ai-free-text')).toBeNull();
  expect(inputs[3].getAttribute('data-ai-free-text')).toBe('false');
});
