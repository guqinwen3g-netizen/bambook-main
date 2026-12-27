// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('./workspace', () => ({
  useMistWorkspace: () => ({
    readFile: vi.fn(async () => new Blob(['ok'], { type: 'text/plain' })),
    downloadFile: vi.fn(async () => undefined),
  }),
}));

import { reviewSignatureImage, type MistReview } from './reviews';
import { useFilePreview } from './files';
import { Nav, type NavCtx, type Route } from '../nav';
import { AiGuideOverlay, MistRoot } from '../../../../components/mist';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  if (host) {
    host.remove();
    host = null;
  }
  vi.restoreAllMocks();
});

describe('Wave D3 Step 1: Blob URL, listener cleanup & route-switch state resets', () => {
  it('reviewSignatureImage does not allocate Blob URL when aborted after arrayBuffer resolves', async () => {
    const controller = new AbortController();
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:leaked');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      arrayBuffer: async () => {
        controller.abort();
        return new TextEncoder().encode('<svg/>').buffer;
      },
    } as unknown as Response);

    const row = {
      id: 'rev-1',
      workspaceId: 'ws-1',
      workspaceName: '测试公司',
      revision: 1,
      canDecide: true,
      signatureFileId: 'sig-1',
    } as MistReview;

    const url = await reviewSignatureImage(row, controller.signal);
    expect(url).toBeNull();
    expect(createUrl).not.toHaveBeenCalled();
  });

  it('useFilePreview closes open preview modal when route.id changes', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    const sampleFile = {
      id: 'f-1',
      name: 'spec.txt',
      mime: 'text/plain',
      size: 12,
      uploadedAt: '2026-12-27T00:00:00Z',
    };

    let openFn: ((file: typeof sampleFile) => void) | null = null;
    function Harness() {
      const preview = useFilePreview();
      openFn = preview.open;
      return <div data-has-preview={preview.node ? 'yes' : 'no'}>{preview.node}</div>;
    }

    const renderWithRoute = (route: Route) => {
      const ctx: NavCtx = {
        route,
        go: vi.fn(),
        theme: 'light',
        toggleTheme: vi.fn(),
        openPalette: vi.fn(),
        openAI: vi.fn(),
      };
      act(() => {
        root!.render(
          <MistRoot>
            <Nav.Provider value={ctx}>
              <Harness />
            </Nav.Provider>
          </MistRoot>,
        );
      });
    };

    renderWithRoute({ view: 'shipments', id: 'SHP-A' });
    act(() => openFn?.(sampleFile));
    expect(host.querySelector('[data-has-preview]')?.getAttribute('data-has-preview')).toBe('yes');

    renderWithRoute({ view: 'shipments', id: 'SHP-B' });
    expect(host.querySelector('[data-has-preview]')?.getAttribute('data-has-preview')).toBe('no');
  });

  it('AiGuideOverlay cleans up .mist-side transitionend listener and reveal timers on immediate skip', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    const addSpy = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    const removeSpy = vi.spyOn(HTMLElement.prototype, 'removeEventListener');
    const onClose = vi.fn();

    act(() => {
      root!.render(
        <MistRoot>
          <aside className="mist-side" />
          <AiGuideOverlay
            steps={[{ target: 'nav.missing', title: '缺失导航', body: '测试' }]}
            activeIndex={0}
            onStepChange={() => {}}
            waitTimeoutMs={0}
            onClose={onClose}
          />
        </MistRoot>,
      );
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    const addedTransition = addSpy.mock.calls.filter(([type]) => type === 'transitionend');
    const removedTransition = removeSpy.mock.calls.filter(([type]) => type === 'transitionend');
    expect(addedTransition.length).toBeGreaterThan(0);
    expect(removedTransition.length).toBe(addedTransition.length);
  });
});
