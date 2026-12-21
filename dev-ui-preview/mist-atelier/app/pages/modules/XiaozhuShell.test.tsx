// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { XiaozhuComposer, XiaozhuEmpty, greeting } from './XiaozhuShell';
import { bindBusinessClock } from '../../runtime/businessClock';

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

it('W109: shows readable attachment sizes, preserves DOM identity on removal, and guards voice start against double clicks', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const file1 = new File([new Uint8Array(12 * 1024)], 'first.pdf', { type: 'application/pdf', lastModified: 100 });
  const file2 = new File([new Uint8Array(Math.round(1.5 * 1024 * 1024))], 'second.xlsx', { type: 'application/octet-stream', lastModified: 200 });
  let resolveVoice!: () => void;
  const start = vi.fn<() => Promise<void> | void>(() => undefined);
  start.mockImplementationOnce(() => new Promise<void>(resolve => { resolveVoice = resolve; }));
  const render = (files: File[], voiceAvailable = false) => (
    <XiaozhuComposer value="" onChange={() => {}} onSend={() => {}}
      ready={false} busy={false} sources={[]} onRemoveSource={() => {}} onAttach={() => {}}
      files={files} onAddFiles={() => {}} onRemoveFile={() => {}}
      attachmentRefs={[]} onRemoveAttachmentRef={() => {}}
      voice={{ state: 'idle', start } as any}
      voiceAvailable={voiceAvailable} field={{ current: null }} placeholder="向助手提问" />
  );
  try {
    await act(async () => root.render(render([file1, file2])));
    expect(host.textContent).toContain('12 KB');
    expect(host.textContent).toContain('1.5 MB');
    const secondNodeBefore = Array.from(host.querySelectorAll('[data-attachment]'))[1];
    expect(secondNodeBefore.textContent).toContain('second.xlsx');

    // Removing the first file preserves the exact DOM node of the second file (stable key)
    await act(async () => root.render(render([file2])));
    const secondNodeAfter = host.querySelector('[data-attachment]');
    expect(secondNodeAfter).toBe(secondNodeBefore);

    // Duplicate File reference does not trigger React duplicate key warning
    await act(async () => root.render(render([file2, file2])));
    expect(errorSpy.mock.calls.some(args => String(args[0]).includes('same key'))).toBe(false);

    // Voice start double-click guard
    await act(async () => root.render(render([], true)));
    const voiceBtn = host.querySelector('button[data-kind="voice"]') as HTMLButtonElement;
    await act(async () => {
      voiceBtn.click();
      voiceBtn.click();
    });
    expect(start).toHaveBeenCalledTimes(1);
    await act(async () => { voiceBtn.click(); });
    expect(start).toHaveBeenCalledTimes(1);
    await act(async () => { resolveVoice(); });
    await act(async () => { voiceBtn.click(); });
    expect(start).toHaveBeenCalledTimes(2);

    // Rejecting async voice.start releases lock after settling
    let rejectVoice!: (err: Error) => void;
    start.mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectVoice = reject; }));
    await act(async () => { voiceBtn.click(); });
    expect(start).toHaveBeenCalledTimes(3);
    await act(async () => { voiceBtn.click(); });
    expect(start).toHaveBeenCalledTimes(3);
    await act(async () => { rejectVoice(new Error('mic denied')); });
    await act(async () => { voiceBtn.click(); });
    expect(start).toHaveBeenCalledTimes(4);

    // Synchronous throw releases lock immediately
    const windowErrors: string[] = [];
    const onWindowError = (event: ErrorEvent) => {
      windowErrors.push(event.error instanceof Error ? event.error.message : String(event.message));
      event.preventDefault();
    };
    window.addEventListener('error', onWindowError);
    try {
      start.mockImplementationOnce(() => { throw new Error('voice unavailable'); });
      await act(async () => { voiceBtn.click(); });
      expect(windowErrors).toContain('voice unavailable');
      expect(start).toHaveBeenCalledTimes(5);
      await act(async () => { voiceBtn.click(); });
      expect(start).toHaveBeenCalledTimes(6);
    } finally {
      window.removeEventListener('error', onWindowError);
    }
  } finally {
    errorSpy.mockRestore();
    await act(async () => root.unmount());
    host.remove();
  }
});

it('W122 NIT-4/NIT-5: triggers @ reference picker after English punctuation (,;:) and derives default greeting from businessNow()', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const reference = vi.fn();
  const render = (value: string) => (
    <XiaozhuComposer value={value} onChange={() => {}} onSend={() => {}}
      ready={false} busy={false} sources={[]} onRemoveSource={() => {}} onAttach={reference}
      files={[]} onAddFiles={() => {}} onRemoveFile={() => {}}
      attachmentRefs={[]} onRemoveAttachmentRef={() => {}}
      voice={{ state: 'idle' } as any}
      voiceAvailable={false} field={{ current: null }} placeholder="向助手提问" />
  );
  try {
    for (const prefix of ['check,', 'note;', 'ref:']) {
      await act(async () => root.render(render(prefix)));
      const textarea = host.querySelector('textarea')!;
      textarea.setSelectionRange(prefix.length, prefix.length);
      const event = new KeyboardEvent('keydown', { key: '@', bubbles: true, cancelable: true });
      await act(async () => textarea.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(true);
    }
    expect(reference).toHaveBeenCalledTimes(3);

    // Mid-word email address and URL colon (https://user:) should not trigger @ reference picker
    for (const prefix of ['user', 'https://user:', 'http://admin:']) {
      await act(async () => root.render(render(prefix)));
      const textarea = host.querySelector('textarea')!;
      textarea.setSelectionRange(prefix.length, prefix.length);
      const skippedAt = new KeyboardEvent('keydown', { key: '@', bubbles: true, cancelable: true });
      await act(async () => textarea.dispatchEvent(skippedAt));
      expect(skippedAt.defaultPrevented).toBe(false);
    }
    expect(reference).toHaveBeenCalledTimes(3);

    // greeting() default time uses businessNow() (01:00 UTC = 09:00 Beijing -> 早上好; 13:00 UTC = 21:00 Beijing -> 晚上好)
    bindBusinessClock({ mode: 'fixed', at: '2026-12-20T01:00:00.000Z', timezone: 'Asia/Shanghai' });
    expect(greeting('林')).toBe('早上好，林');
    bindBusinessClock({ mode: 'fixed', at: '2026-12-20T13:00:00.000Z', timezone: 'Asia/Shanghai' });
    expect(greeting('林')).toBe('晚上好，林');

    // XiaozhuEmpty updates greeting after async bindBusinessClock without stale useMemo cache
    bindBusinessClock({ mode: 'fixed', at: '2026-12-20T01:00:00.000Z', timezone: 'Asia/Shanghai' });
    await act(async () => root.render(<XiaozhuEmpty name="林" suggestions={[]} onPick={() => {}}><div /></XiaozhuEmpty>));
    expect(host.textContent).toContain('早上好，林');
    bindBusinessClock({ mode: 'fixed', at: '2026-12-20T13:00:00.000Z', timezone: 'Asia/Shanghai' });
    await act(async () => root.render(<XiaozhuEmpty name="林" suggestions={[]} onPick={() => {}}><div /></XiaozhuEmpty>));
    expect(host.textContent).toContain('晚上好，林');
  } finally {
    bindBusinessClock(undefined);
    await act(async () => root.unmount());
    host.remove();
  }
});

it('Track C P1-3: keeps one-click voice retry button available on error even when draft text is present', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const start = vi.fn();
  try {
    await act(async () => root.render(
      <XiaozhuComposer
        value="已输入半截草稿"
        onChange={() => {}}
        onSend={() => {}}
        ready={true}
        busy={false}
        sources={[]}
        onRemoveSource={() => {}}
        onAttach={() => {}}
        files={[]}
        onAddFiles={() => {}}
        onRemoveFile={() => {}}
        attachmentRefs={[]}
        onRemoveAttachmentRef={() => {}}
        voice={{ state: 'error', error: '语音连接失败，请重试', start } as any}
        voiceAvailable={true}
        field={{ current: null }}
        placeholder="向助手提问"
      />,
    ));
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe('语音连接失败，请重试');
    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-voice-retry]');
    expect(retryBtn).not.toBeNull();
    expect(retryBtn!.textContent).toContain('重试语音');
    await act(async () => { retryBtn!.click(); });
    expect(start).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
