// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { MistRoot, Field, UploadZone, ToastProvider, useToast, FilePreview, type PreviewFile } from './index';
import { DateInput } from './DateInput';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let mountedRoot: Root | null = null;
let container: HTMLDivElement | null = null;

function mount(node: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  mountedRoot = createRoot(container);
  act(() => { mountedRoot!.render(node); });
  return container;
}

afterEach(() => {
  if (mountedRoot) { act(() => { mountedRoot!.unmount(); }); mountedRoot = null; }
  if (container) { container.remove(); container = null; }
  vi.restoreAllMocks();
});

describe('Wave R1 前端原语、键盘无障碍与样式防护', () => {
  it('R1 P1-1: UploadZone 点击不触发子 input 冒泡递归重入，且在 Field 下只触发一次原生点击', () => {
    const onFiles = vi.fn();
    const host = mount(
      <MistRoot>
        <Field label="附件"><UploadZone onFiles={onFiles} /></Field>
      </MistRoot>,
    );
    const zone = host.querySelector('.mist-upload') as HTMLElement;
    const input = host.querySelector('input[type="file"]') as HTMLInputElement;
    let calls = 0;
    vi.spyOn(input, 'click').mockImplementation(function (this: HTMLInputElement) {
      calls += 1;
      if (calls > 5) throw new RangeError('Maximum call stack size exceeded');
      this.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(() => {
      act(() => { zone.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    }).not.toThrow();
    expect(calls).toBe(1);
  });

  it('R1 P1-2: DateInput 打开状态聚焦输入框按 Esc 正确关闭，且 IME 组合态按 Esc 不误关', () => {
    const host = mount(
      <MistRoot>
        <DateInput aria-label="交期" defaultValue="2026-10-15" />
      </MistRoot>,
    );
    const input = host.querySelector('input[type="date"]') as HTMLInputElement;
    const trigger = host.querySelector('.mist-date-trigger') as HTMLButtonElement;
    act(() => { trigger.click(); });
    expect(document.querySelector('[data-mist-date-picker]')).toBeTruthy();

    act(() => {
      input.focus();
      const imeEv = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      Object.defineProperty(imeEv, 'keyCode', { value: 229 });
      input.dispatchEvent(imeEv);
    });
    expect(document.querySelector('[data-mist-date-picker]')).toBeTruthy();

    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(document.querySelector('[data-mist-date-picker]')).toBeNull();
  });

  it('R1 P1-3: FilePreview 忽略带修饰键的系统快捷键与 IME 组合按键', () => {
    const onIndex = vi.fn();
    const files: PreviewFile[] = [
      { id: 'f1', name: 'a.png', mimeType: 'image/png', size: 10 },
      { id: 'f2', name: 'b.png', mimeType: 'image/png', size: 10 },
    ];
    mount(
      <MistRoot>
        <FilePreview
          open
          files={files}
          index={0}
          onIndex={onIndex}
          onClose={vi.fn()}
          load={async () => new Blob(['x'], { type: 'image/png' })}
        />
      </MistRoot>,
    );
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', metaKey: true, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
      const imeEv = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true });
      Object.defineProperty(imeEv, 'isComposing', { value: true });
      window.dispatchEvent(imeEv);
    });
    expect(onIndex).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(onIndex).toHaveBeenCalledWith(1);
  });

  it('R1 P2-1: ToastProvider 在中文 IME 组合态按 Esc 不误消活跃 Toast', () => {
    function Trigger() {
      const toast = useToast();
      return <button type="button" onClick={() => toast('保存失败', 'bad')}>触发</button>;
    }
    const host = mount(<MistRoot><ToastProvider><Trigger /></ToastProvider></MistRoot>);
    const btn = host.querySelector('button') as HTMLButtonElement;
    act(() => { btn.click(); });
    expect(document.querySelector('.mist-toast')).toBeTruthy();

    act(() => {
      const imeEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      Object.defineProperty(imeEvent, 'isComposing', { value: true });
      document.dispatchEvent(imeEvent);
    });
    expect(document.querySelector('.mist-toast')).toBeTruthy();

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(document.querySelector('.mist-toast')).toBeNull();
  });

  it('R1 P1-5/P1-6/P2-3/P2-4: patterns.css 移动端导航抽屉隐藏小竹、语音聆听对比度与打印样式完整且未破坏滚动条规则', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'styles/mist/patterns.css'), 'utf8');
    expect(css).toContain('.mist-root:has(.mist-app[data-menu-open]) > :is(.mist-ai-capsule, .mist-ai-float, .mist-ai-takeover-dock)');
    expect(css).toMatch(/\.mist-ai-voice-btn\[data-voice-listening="true"\]\s*\{[^}]*color:\s*var\(--mist-ai-ink\)/);
    expect(css).toMatch(/--mist-on-media:\s*[^\n;]+;/);
    expect(css).toContain('.mist-mail-listpane');
    expect(css).toContain('.mist-xz-dock');
    expect(css).toContain('.mist-root:has(> .mist-ai-float) .mist-shell-notices { z-index: calc(var(--mist-z-overlay) + 4);');
  });
});
