// @vitest-environment jsdom
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent } from '@testing-library/dom';
import { MistRoot, Select, ToastProvider, UploadZone } from '../../../../components/mist';
import { runPageNavigationGuards, type PageNavigationGuard } from '../../../../components/mist/pageNavigation';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { authenticatedEventStream } from '../../../../services/authenticatedEventStream';
import { scanVisibleGuideTargets } from '../runtime/aiGuide';
import { OptionInput } from './OptionInput';

const mocks = vi.hoisted(() => ({
  session: {
    status: 'authenticated',
    sessionKey: 'sess-as1-a',
    user: { id: 'u-1', displayName: 'Ops User', companyId: 'co-1' },
    hasPermission: (_p: string) => true,
    canAccessView: (_v: string) => true,
    localMode: false,
  } as any,
  workspace: {
    state: null as MistState | null,
    workspace: { id: 'ws-as1', revision: 3, name: 'Test Co', access: { hidden: [] as any[] } },
    loading: false,
    saving: false,
    pending: null as any,
    pendingCreate: null as any,
    error: '',
    run: vi.fn(async () => ({ id: 'r1', revision: 4, result: {} })),
    createWorkspace: vi.fn(async () => ({ workspace: { id: 'ws-new', revision: 1 } })),
    refresh: vi.fn(async () => {}),
    uploadFile: vi.fn(async () => ({ id: 'file-up-1', name: 'up.png', mimeType: 'image/png', size: 12 })),
    downloadFile: vi.fn(),
  } as any,
  nav: {
    route: { view: 'shipments' } as any,
    go: vi.fn(),
    back: vi.fn(),
    canBack: false,
  } as any,
}));

vi.mock('../runtime/auth', () => ({
  useMistSession: () => mocks.session,
  useOptionalMistSession: () => mocks.session,
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => mocks.workspace,
  useOptionalMistWorkspace: () => mocks.workspace,
}));

vi.mock('../nav', () => ({
  useNav: () => mocks.nav,
  useOptionalNav: () => mocks.nav,
  Nav: React.createContext(null),
}));

import { DraftFiles } from './modules/fulfillmentKit';
import { ShipmentDepartureDialog } from './modules/ShipmentDepartureDialog';
import { CompanySealsSection } from './modules/CompanySeals';

function makeCtx(): MistContext {
  let n = 0;
  return {
    id: () => `as1-${++n}`,
    consumeBusinessNumber: (p: string) => `${p}-2026-${String(++n).padStart(4, '0')}`,
    now: '2026-10-22T08:00:00Z',
    actorId: 'u-1',
    actorName: 'Ops User',
    members: [{ id: 'u-1', name: 'Ops User', active: true, groups: ['fabric', 'garment'] }],
  };
}

function makeState(): MistState {
  const ctx = makeCtx();
  const state = createMistState(ctx, 'empty');
  state.settings.businessClock = { mode: 'fixed', at: '2026-10-22T08:00:00Z', timezone: 'Asia/Shanghai' };
  state.files.push({ id: 'file-1', name: 'doc.pdf', mimeType: 'application/pdf', size: 100, uploadedAt: ctx.now, uploadedBy: 'u-1' } as any);
  state.fulfillment.shipments.push({
    id: 'shp-1', code: 'SHP-001', mode: 'sea', state: 'ready', tradeScope: 'export',
    lines: [], fileIds: ['file-1'], createdAt: ctx.now,
  } as any);
  return state;
}

describe('Wave AS1 Frontend Fieldset-Lock, Multi-Guard, OptionInput & Stream Guards', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    mocks.session.hasPermission = () => true;
    mocks.session.canAccessView = () => true;
    mocks.session.sessionKey = 'sess-as1-a';
    mocks.workspace.state = makeState();
    mocks.workspace.saving = false;
    mocks.workspace.loading = false;
    mocks.workspace.pending = null;
    mocks.workspace.pendingCreate = null;
    mocks.workspace.run.mockClear();
    mocks.workspace.uploadFile.mockClear();
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    container.remove();
    vi.restoreAllMocks();
  });

  it('AS1-01: scanVisibleGuideTargets treats controls inside <fieldset disabled> as disabled except first <legend> child', () => {
    const fs = document.createElement('fieldset');
    fs.disabled = true;
    const legend = document.createElement('legend');
    const legendBtn = document.createElement('button');
    legendBtn.type = 'button';
    legendBtn.textContent = '图例按钮';
    legendBtn.setAttribute('data-ai-guide', 'test.legend-btn');
    legend.appendChild(legendBtn);
    const bodyBtn = document.createElement('button');
    bodyBtn.type = 'button';
    bodyBtn.textContent = '锁定按钮';
    bodyBtn.setAttribute('data-ai-guide', 'test.locked-btn');
    const bodyInput = document.createElement('input');
    bodyInput.type = 'text';
    bodyInput.setAttribute('aria-label', '锁定输入');
    bodyInput.setAttribute('data-ai-guide', 'test.locked-input');
    fs.append(legend, bodyBtn, bodyInput);
    container.appendChild(fs);

    for (const el of [legendBtn, bodyBtn, bodyInput]) {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        x: 10, y: 10, width: 100, height: 32, top: 10, left: 10, right: 110, bottom: 42, toJSON: () => ({}),
      } as DOMRect);
    }

    const targets = scanVisibleGuideTargets(container);
    const legendTarget = targets.find(t => t.key === 'test.legend-btn');
    const lockedBtnTarget = targets.find(t => t.key === 'test.locked-btn');
    const lockedInputTarget = targets.find(t => t.key === 'test.locked-input');
    expect(legendTarget?.disabled).toBeFalsy();
    expect(lockedBtnTarget?.disabled).toBe(true);
    expect(lockedInputTarget?.disabled).toBe(true);
  });

  it('AS1-02: runPageNavigationGuards runs active guards in LIFO order and restores earlier confirmed guards on cancel', () => {
    const order: string[] = [];
    const restored: string[] = [];
    const g1 = ((proceed: () => void, onCancel?: () => void) => {
      order.push('g1');
      onCancel?.();
    }) as PageNavigationGuard;
    g1.isActive = () => true;
    g1.restore = () => restored.push('g1');

    const g2 = ((proceed: () => void) => {
      order.push('g2');
      proceed();
    }) as PageNavigationGuard;
    g2.isActive = () => true;
    g2.restore = () => restored.push('g2');

    const navigate = vi.fn();
    const onCancel = vi.fn();
    runPageNavigationGuards([g1, g2], navigate, onCancel);

    expect(order).toEqual(['g2', 'g1']);
    expect(navigate).not.toHaveBeenCalled();
    expect(restored).toEqual(['g2']);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('AS1-05: UploadZone and Select respect ancestor <fieldset disabled> including open-menu auto-close', async () => {
    const onFiles = vi.fn();
    const onSelect = vi.fn();
    function Harness({ locked }: { locked: boolean }) {
      return (
        <MistRoot>
          <fieldset disabled={locked}>
            <UploadZone title="拖拽上传" onFiles={onFiles} />
            <Select aria-label="状态选择" value="a" options={[{ value: 'a', label: '选项A' }, { value: 'b', label: '选项B' }]} onChange={e => onSelect(e.target.value)} />
          </fieldset>
        </MistRoot>
      );
    }

    await act(async () => { root.render(<Harness locked={false} />); });
    const trigger = container.querySelector('select[aria-haspopup="listbox"]') as HTMLSelectElement;
    expect(trigger).toBeTruthy();

    // Open Select menu while enabled
    await act(async () => { fireEvent.click(trigger, { detail: 0 }); });
    expect(document.querySelector('[role="listbox"]')).toBeTruthy();

    // Toggle ancestor <fieldset disabled> -> open portal menu must auto-close and refuse re-opening
    await act(async () => { root.render(<Harness locked={true} />); });
    await act(async () => { await Promise.resolve(); });
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    await act(async () => { fireEvent.click(trigger, { detail: 0 }); });
    expect(document.querySelector('[role="listbox"]')).toBeNull();

    // UploadZone drop inside <fieldset disabled> must not call onFiles
    const dropzone = container.querySelector('.mist-upload') as HTMLElement;
    const f = new File(['hello'], 'test.txt', { type: 'text/plain' });
    await act(async () => {
      fireEvent.drop(dropzone, { dataTransfer: { files: [f] } });
    });
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('AS1-05/09: DraftFiles, CompanySealsSection and ShipmentDepartureDialog lock on pendingCreate and auto-close on permission revocation', async () => {
    const onClose = vi.fn();
    mocks.workspace.pendingCreate = { id: 'pc-1' };
    const onChange = vi.fn();

    await act(async () => {
      root.render(
        <MistRoot><ToastProvider>
          <DraftFiles ids={['file-1']} onChange={onChange} />
          <CompanySealsSection canManage />
          <ShipmentDepartureDialog shipment={mocks.workspace.state!.fulfillment.shipments[0]} onClose={onClose} />
        </ToastProvider></MistRoot>,
      );
    });

    // DraftFiles hides Remove and disables UploadZone under pendingCreate
    expect(container.textContent).not.toContain('移除');
    const draftDrop = container.querySelector('.mist-upload') as HTMLElement;
    expect(draftDrop.getAttribute('data-disabled')).toBe('true');

    // CompanySealsSection register button disabled under pendingCreate
    const registerBtn = container.querySelector('[data-ai-guide="admin.seals-register"]') as HTMLButtonElement;
    expect(registerBtn.disabled).toBe(true);

    // ShipmentDepartureDialog submit disabled under pendingCreate, and auto-closes when logistics:handle is revoked
    const departSubmit = document.querySelector('[data-ai-guide="shipment-departure.submit"]') as HTMLButtonElement;
    expect(departSubmit.disabled).toBe(true);

    mocks.session.hasPermission = (perm: string) => perm !== 'logistics:handle';
    await act(async () => {
      root.render(
        <MistRoot><ToastProvider>
          <ShipmentDepartureDialog shipment={mocks.workspace.state!.fulfillment.shipments[0]} onClose={onClose} />
        </ToastProvider></MistRoot>,
      );
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('AS1-14: OptionInput stays in custom input while typing a prefix matching a preset option and collapses on blur if exact match', async () => {
    function Harness() {
      const [val, setVal] = React.useState('');
      return (
        <MistRoot>
          <OptionInput ariaLabel="装运港" value={val} onChange={setVal} options={[{ value: '上海', label: '上海' }, { value: '宁波', label: '宁波' }]} />
        </MistRoot>
      );
    }
    await act(async () => { root.render(<Harness />); });
    const trigger = container.querySelector('select[aria-haspopup="listbox"]') as HTMLSelectElement;
    await act(async () => { fireEvent.click(trigger, { detail: 0 }); });
    const customOpt = [...document.querySelectorAll('[role="option"]')].find(el => el.textContent?.includes('其他（手动填写）')) as HTMLElement;
    expect(customOpt).toBeTruthy();
    await act(async () => { fireEvent.click(customOpt); });

    const input = container.querySelector('input[aria-label="装运港（手动填写）"]') as HTMLInputElement;
    expect(input).toBeTruthy();

    // Typing "上海" (exact match of existing option) must NOT unmount the custom input mid-typing
    await act(async () => { fireEvent.change(input, { target: { value: '上海' } }); });
    const inputStillMounted = container.querySelector('input[aria-label="装运港（手动填写）"]') as HTMLInputElement;
    expect(inputStillMounted).toBe(input);

    // Continuing to type "上海外高桥" succeeds seamlessly
    await act(async () => { fireEvent.change(inputStillMounted, { target: { value: '上海外高桥' } }); });
    expect(inputStillMounted.value).toBe('上海外高桥');

    // Changing back to exact match "上海" and blurring collapses back to preset selector cleanly
    await act(async () => { fireEvent.change(inputStillMounted, { target: { value: '上海' } }); });
    await act(async () => { inputStillMounted.focus(); inputStillMounted.blur(); fireEvent.focusOut(inputStillMounted); });
    expect(container.querySelector('input[aria-label="装运港（手动填写）"]')).toBeNull();
    expect(container.querySelector('select[aria-haspopup="listbox"]')).toBeTruthy();
  });

  it('AS1-16: authenticatedEventStream aborts active stream when auth snapshot becomes null and cancels body on 401', async () => {
    let authChanged: (() => void) | null = null;
    let currentAuth: { url: string; headers: Record<string, string>; identity: string } | null = {
      url: 'https://example.invalid/events',
      headers: { Authorization: 'Bearer tok-1' },
      identity: 'user-1',
    };
    const abortSignals: AbortSignal[] = [];
    const cancelSpy = vi.fn(async () => {});

    const fetchMock = vi.fn()
      // First connection: returns 401 with body -> body.cancel() must be called
      .mockResolvedValueOnce({
        status: 401,
        ok: false,
        headers: new Headers({ 'content-type': 'application/json' }),
        body: { cancel: cancelSpy },
      } as any)
      // Second connection: stays pending until aborted when snapshot throws/becomes null
      .mockImplementationOnce((_url: string, init?: RequestInit) => {
        if (init?.signal) abortSignals.push(init.signal);
        return new Promise(() => {});
      });
    vi.stubGlobal('fetch', fetchMock);

    const stop = authenticatedEventStream({
      snapshot: () => {
        if (!currentAuth) throw new Error('signed out');
        return currentAuth;
      },
      observe: fn => { authChanged = fn; return () => { authChanged = null; }; },
      onEvent: () => {},
    });

    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    // Switch identity to open a live stream
    currentAuth = { url: 'https://example.invalid/events', headers: { Authorization: 'Bearer tok-2' }, identity: 'user-2' };
    authChanged?.();
    await act(async () => { await Promise.resolve(); });
    expect(abortSignals).toHaveLength(1);
    expect(abortSignals[0].aborted).toBe(false);

    // Auth snapshot drops to null/throws -> must immediately abort the active stream!
    currentAuth = null;
    authChanged?.();
    expect(abortSignals[0].aborted).toBe(true);
    stop();
  });
});
