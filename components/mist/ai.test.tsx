// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssistantDrawer, MistRoot } from './index';
import { extractClipboardFiles, formatAssistantErrorMessage } from './ai';
import { XiaozhuComposer } from '../../dev-ui-preview/mist-atelier/app/pages/modules/XiaozhuShell';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: Array<() => void> = [];
function render(element: React.ReactNode) {
  const container = document.createElement('div');
  document.body.append(container);
  const root: Root = createRoot(container);
  act(() => root.render(element));
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  return container;
}

function dispatchPasteWithFiles(target: HTMLElement, files: File[]) {
  const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, 'clipboardData', {
    configurable: true,
    value: { files, items: [] },
  });
  target.dispatchEvent(event);
  return event;
}

afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
  document.body.innerHTML = '';
});

describe('AssistantDrawer & XiaozhuComposer W6-B P1-4, P1-6, P2-1', () => {
  it('P1-4: extracts pasted screenshot/PDF/Excel files in AssistantDrawer and XiaozhuComposer while leaving plain-text paste untouched', () => {
    const fixedNow = new Date(2026, 11, 22, 9, 5, 8);
    const unnamedPng = new File([new Uint8Array([1, 2, 3])], '', { type: 'image/png' });
    const namedPdf = new File([new Uint8Array([4, 5, 6])], 'po-sheet.pdf', { type: 'application/pdf' });
    const extracted = extractClipboardFiles({ files: [unnamedPng, namedPdf], items: [] } as unknown as DataTransfer, fixedNow);
    expect(extracted).toHaveLength(2);
    expect(extracted[0].name).toBe('screenshot-20261222-090508.png');
    expect(extracted[1].name).toBe('po-sheet.pdf');

    // 1) Floating AssistantDrawer onPaste
    const onAttachFiles = vi.fn(() => true);
    render(
      <MistRoot>
        <AssistantDrawer open onClose={() => {}} onSend={() => {}} messages={[]} onAttachFiles={onAttachFiles} />
      </MistRoot>,
    );
    const floatArea = document.body.querySelector<HTMLTextAreaElement>('textarea[aria-label="输入问题"]')!;
    expect(floatArea).toBeTruthy();

    let pasteEvt!: ClipboardEvent;
    act(() => {
      pasteEvt = dispatchPasteWithFiles(floatArea, [new File([new Uint8Array([9, 8])], '', { type: 'image/png' })]);
    });
    expect(pasteEvt.defaultPrevented).toBe(true);
    expect(onAttachFiles).toHaveBeenCalledTimes(1);
    const pastedFiles = onAttachFiles.mock.calls[0][0] as File[];
    expect(pastedFiles[0].name).toMatch(/^screenshot-\d{8}-\d{6}\.png$/);

    // Plain-text paste (no files) MUST NOT preventDefault or invoke onAttachFiles
    let textPasteEvt!: ClipboardEvent;
    act(() => {
      textPasteEvt = dispatchPasteWithFiles(floatArea, []);
    });
    expect(textPasteEvt.defaultPrevented).toBe(false);
    expect(onAttachFiles).toHaveBeenCalledTimes(1);

    // 2) Full-page XiaozhuComposer onPaste
    const onAddFiles = vi.fn();
    const fieldRef = React.createRef<HTMLTextAreaElement>();
    const stubVoice = {
      state: 'idle',
      error: '',
      muted: false,
      audioBlocked: false,
      transcript: '',
      reply: '',
      pendingUiDemo: null,
      start: vi.fn(),
      end: vi.fn(),
      toggleMute: vi.fn(),
      interrupt: vi.fn(),
      unlockAudio: vi.fn(),
      followTask: vi.fn(),
      confirmUiDemo: vi.fn(),
      cancelUiDemo: vi.fn(),
      reportUiDemoResult: vi.fn(),
    } as any;
    const composerHost = render(
      <MistRoot>
        <XiaozhuComposer
          value=""
          onChange={() => {}}
          onSend={() => {}}
          ready={false}
          busy={false}
          sources={[]}
          onRemoveSource={() => {}}
          onAttach={() => {}}
          files={[]}
          onAddFiles={onAddFiles}
          onRemoveFile={() => {}}
          attachmentRefs={[]}
          onRemoveAttachmentRef={() => {}}
          voice={stubVoice}
          voiceAvailable={false}
          field={fieldRef}
          placeholder="问小竹"
        />
      </MistRoot>,
    );
    const fullArea = composerHost.querySelector<HTMLTextAreaElement>('textarea[aria-label="向助手提问"]')!;
    let fullPasteEvt!: ClipboardEvent;
    act(() => {
      fullPasteEvt = dispatchPasteWithFiles(fullArea, [new File([new Uint8Array([7, 7])], 'costing.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })]);
    });
    expect(fullPasteEvt.defaultPrevented).toBe(true);
    expect(onAddFiles).toHaveBeenCalledTimes(1);
    expect((onAddFiles.mock.calls[0][0] as File[])[0].name).toBe('costing.xlsx');
  });

  it('P1-6 & P2-1: localizes raw network/timeout/429 errors via formatAssistantErrorMessage and keeps 完整版 button stable when expandDisabled', () => {
    expect(formatAssistantErrorMessage(new Error('Failed to fetch'))).toBe('网络连接异常，请稍后重试');
    expect(formatAssistantErrorMessage(new Error('Load failed'))).toBe('网络连接异常，请稍后重试');
    expect(formatAssistantErrorMessage('NetworkError when attempting to fetch resource')).toBe('网络连接异常，请稍后重试');
    expect(formatAssistantErrorMessage('Request timeout after 30s')).toBe('请求响应超时，请稍后重试');
    expect(formatAssistantErrorMessage('HTTP 429 Too Many Requests')).toBe('请求过于频繁，请稍后重试');

    const onExpand = vi.fn();
    render(
      <MistRoot>
        <AssistantDrawer open busy expandDisabled onExpand={onExpand} onClose={() => {}} onSend={() => {}} messages={[]} />
      </MistRoot>,
    );
    const expandBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="完整版"]');
    expect(expandBtn).not.toBeNull();
    expect(expandBtn!.disabled).toBe(true);
    act(() => { expandBtn!.click(); });
    expect(onExpand).not.toHaveBeenCalled();
  });
});
