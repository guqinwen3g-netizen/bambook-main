// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { XiaozhuComposer } from './XiaozhuShell';

it('selects or drops several files and opens business references with @ in the same draft', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const files = [new File(['pdf'], 'delivery.pdf'), new File(['sheet'], 'quantity.xlsx')];
  const add = vi.fn(), reference = vi.fn(), send = vi.fn();
  try {
    await act(async () => root.render(<XiaozhuComposer value="" onChange={() => {}} onSend={send}
      ready={false} busy={false} sources={[]} onRemoveSource={() => {}} onAttach={reference}
      files={[]} onAddFiles={add} onRemoveFile={() => {}} voice={{ state: 'idle' } as any}
      attachmentRefs={[]} onRemoveAttachmentRef={() => {}}
      voiceAvailable={false} field={{ current: null }} placeholder="向助手提问" />));
    const input = host.querySelector('input[type=file]') as HTMLInputElement;
    expect(input.multiple).toBe(true);
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: { types: ['Files'], files } });
    await act(async () => host.querySelector('.mist-xz-composer')!.dispatchEvent(drop));
    expect(add.mock.calls).toEqual([[files], [files]]);
    expect(drop.defaultPrevented).toBe(true);
    const textarea = host.querySelector('textarea')!;
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: '@', bubbles: true })));
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(reference).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('guards IME Enter during composition and 120ms end window, and resets drag state safely', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const send = vi.fn();
  const render = (props: { busy?: boolean; onAddFiles?: (files: File[]) => void }) => (
    <XiaozhuComposer value="你好" onChange={() => {}} onSend={send}
      ready={!props.busy} busy={Boolean(props.busy)} sources={[]} onRemoveSource={() => {}} onAttach={() => {}}
      files={[]} onAddFiles={props.onAddFiles} onRemoveFile={() => {}} voice={{ state: 'idle' } as any}
      attachmentRefs={[]} onRemoveAttachmentRef={() => {}}
      voiceAvailable={false} field={{ current: null }} placeholder="向助手提问" />
  );
  try {
    await act(async () => root.render(render({ onAddFiles: () => {} })));
    const textarea = host.querySelector('textarea')!;
    const composer = host.querySelector('.mist-xz-composer') as HTMLDivElement;

    // keyCode 229 blocks send
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true })));
    expect(send).not.toHaveBeenCalled();

    // compositionStart -> compositionEnd -> within 120ms blocks send
    await act(async () => textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(send).not.toHaveBeenCalled();
    await act(async () => textarea.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(send).not.toHaveBeenCalled();

    // After 120ms window, Enter sends normally
    vi.advanceTimersByTime(150);
    await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(send).toHaveBeenCalledTimes(1);

    // Missing dataTransfer.types does not throw
    const dragNoTransfer = new Event('dragenter', { bubbles: true, cancelable: true });
    await act(async () => composer.dispatchEvent(dragNoTransfer));
    expect(composer.hasAttribute('data-file-drop')).toBe(false);

    // dragenter sets data-file-drop, window dragend clears it
    const dragEnter = new Event('dragenter', { bubbles: true, cancelable: true });
    Object.defineProperty(dragEnter, 'dataTransfer', { value: { types: ['Files'] } });
    await act(async () => composer.dispatchEvent(dragEnter));
    expect(composer.hasAttribute('data-file-drop')).toBe(true);
    await act(async () => window.dispatchEvent(new Event('dragend')));
    expect(composer.hasAttribute('data-file-drop')).toBe(false);

    // acceptsFiles turning false clears dragging state
    await act(async () => composer.dispatchEvent(dragEnter));
    expect(composer.hasAttribute('data-file-drop')).toBe(true);
    await act(async () => root.render(render({ busy: true, onAddFiles: () => {} })));
    expect(composer.hasAttribute('data-file-drop')).toBe(false);
  } finally {
    vi.useRealTimers();
    await act(async () => root.unmount());
    host.remove();
  }
});
