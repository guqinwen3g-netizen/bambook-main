// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMistCommand, createMistState, type MistCommand } from '../../../../server/src/shared/mistWorkspace';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';

const seam = vi.hoisted(() => ({
  value: null as any,
  nav: null as any,
  session: { sessionKey: 's1', localMode: true, user: { id: 'owner', displayName: '管理员' } } as any,
}));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => seam.value }));
vi.mock('../runtime/auth', () => {
  const useMistSession = () => seam.session;
  return { useMistSession, useOptionalMistSession: useMistSession };
});
vi.mock('../nav', () => ({ useNav: () => seam.nav }));

import { CompanyProfileSection } from './CompanyProfileSection';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement;
let seq = 0;
const ctx = () => ({ id: () => `rec-${++seq}`, now: new Date().toISOString(), actorName: '管理员' });

function paint() {
  root!.render(
    <MistRoot>
      <ToastProvider>
        <CompanyProfileSection member={false} active />
      </ToastProvider>
    </MistRoot>,
  );
}

function mount() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(paint);
}

function button(text: string) {
  const found = [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === text);
  expect(found).toBeDefined();
  return found!;
}

function input(label: string, value: string) {
  const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`input[aria-label="${label}"],textarea[aria-label="${label}"]`)!;
  expect(field).toBeTruthy();
  act(() => {
    const proto = field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return field;
}

function valueOf(label: string) {
  return host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!.value;
}

async function click(item: HTMLElement) {
  await act(async () => item.click());
}

beforeEach(() => {
  vi.clearAllMocks();
  seq = 0;
  seam.nav = null;
  seam.session = { sessionKey: 's1', localMode: true, user: { id: 'owner', displayName: '管理员' } };
  const state = createMistState(ctx(), 'empty');
  state.settings.companyProfile = { legalName: '初始公司', phone: '000' };
  seam.value = {
    state,
    workspace: { id: 'ws-1', name: '第一公司', ownerId: 'owner', revision: 3 },
    loading: false,
    saving: false,
    pending: null,
    error: '',
    refresh: vi.fn(),
    run: vi.fn(async (command: MistCommand) => {
      const next = applyMistCommand(seam.value.state, command, ctx()).state;
      const nextRev = typeof seam.value.workspace?.revision === 'number' ? seam.value.workspace.revision + 1 : 1;
      seam.value = { ...seam.value, state: next, workspace: { ...seam.value.workspace, revision: nextRev } };
      paint();
      return { requestId: 'req', revision: nextRev, result: {} };
    }),
  };
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
});

describe('W140 CompanyProfileSection optimistic revision locking', () => {
  it('passes expectedRevision including 0 and omits it for legacy mocks without valid revision', async () => {
    seam.value = { ...seam.value, workspace: { ...seam.value.workspace, revision: 0 } };
    mount();
    input('联系电话', '111');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenCalledTimes(1);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '111' } } },
      { expectedRevision: 0 },
    );

    for (const badRevision of [undefined, -1, 1.5, NaN]) {
      act(() => root!.unmount());
      host.remove();
      seam.value.run.mockClear();
      const freshState = createMistState(ctx(), 'empty');
      freshState.settings.companyProfile = { legalName: '初始公司', phone: '000' };
      seam.value = { ...seam.value, state: freshState, workspace: { id: 'ws-1', name: '第一公司', revision: badRevision } };
      mount();
      input('联系电话', '222');
      await click(button('保存公司资料'));
      expect(seam.value.run).toHaveBeenCalledTimes(1);
      expect(seam.value.run.mock.calls[0]).toHaveLength(1);
      expect(seam.value.run.mock.calls[0][0]).toEqual({ type: 'settings.update', payload: { companyProfile: { phone: '222' } } });
    }
  });

  it('syncs expectedRevision when clean external refresh pushes new settings and revision', async () => {
    mount();
    const pushed = structuredClone(seam.value.state);
    pushed.settings.companyProfile = { legalName: '后台更新公司', phone: '888' };
    seam.value = { ...seam.value, state: pushed, workspace: { ...seam.value.workspace, revision: 7 } };
    await act(async () => paint());
    expect(valueOf('公司中文抬头')).toBe('后台更新公司');

    // Clean external revision bump without settings object change also syncs
    seam.value = { ...seam.value, workspace: { ...seam.value.workspace, revision: 9 } };
    await act(async () => paint());

    input('联系电话', '999');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '999' } } },
      { expectedRevision: 9 },
    );
  });

  it('locks expectedRevision once dirty even if background pushes newer settings and revision, and keeps it on failure', async () => {
    seam.value.run = vi.fn().mockRejectedValueOnce(new Error('版本冲突，请刷新核对'));
    mount();

    input('联系电话', '123');
    // Background push arrives while dirty
    const pushed = structuredClone(seam.value.state);
    pushed.settings.companyProfile = { legalName: '并发更新公司', phone: '777' };
    seam.value = { ...seam.value, state: pushed, workspace: { ...seam.value.workspace, revision: 8 } };
    await act(async () => paint());

    expect(valueOf('公司中文抬头')).toBe('并发更新公司');
    expect(valueOf('联系电话')).toBe('123');

    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '123' } } },
      { expectedRevision: 3 },
    );
    expect(host.textContent).toContain('版本冲突，请刷新核对');

    // Another background push arrives after failed save; locked version stays 3 on retry
    seam.value = { ...seam.value, workspace: { ...seam.value.workspace, revision: 10 } };
    await act(async () => paint());
    seam.value.run.mockResolvedValueOnce({ requestId: 'req-2', revision: 11, result: {} });
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '123' } } },
      { expectedRevision: 3 },
    );
  });

  it('advances expectedRevision from valid receipt.revision (including 0) and clears when receipt omits revision', async () => {
    // 1. Receipt advances revision to 6 even when workspace.workspace.revision has not updated yet
    seam.value.run = vi.fn(async (command: MistCommand) => {
      const next = applyMistCommand(seam.value.state, command, ctx()).state;
      seam.value = { ...seam.value, state: next }; // intentionally keep workspace.revision at 3
      paint();
      return { requestId: 'r1', revision: 6, result: {} };
    });
    mount();
    input('联系电话', '101');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '101' } } },
      { expectedRevision: 3 },
    );

    input('联系电话', '102');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '102' } } },
      { expectedRevision: 6 },
    );

    // 2. Receipt returns valid 0
    seam.value.run.mockImplementationOnce(async (command: MistCommand) => {
      const next = applyMistCommand(seam.value.state, command, ctx()).state;
      seam.value = { ...seam.value, state: next };
      paint();
      return { requestId: 'r2', revision: 0, result: {} };
    });
    input('联系电话', '103');
    await click(button('保存公司资料'));
    input('联系电话', '104');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '104' } } },
      { expectedRevision: 0 },
    );

    // 3. Receipt omits revision -> cleared to undefined and re-captured from workspace.workspace.revision on next edit/save
    seam.value.run.mockImplementationOnce(async (command: MistCommand) => {
      const next = applyMistCommand(seam.value.state, command, ctx()).state;
      seam.value = { ...seam.value, state: next, workspace: { ...seam.value.workspace, revision: 12 } };
      paint();
      return { requestId: 'r3', result: {} };
    });
    input('联系电话', '105');
    await click(button('保存公司资料'));
    input('联系电话', '106');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '106' } } },
      { expectedRevision: 12 },
    );
  });

  it('re-captures revision on workspace switch and enforces useUnsavedGuard across edit/failure/success', async () => {
    let navCtrl!: ReturnType<typeof usePageNavigationController>;
    function Harness() {
      navCtrl = usePageNavigationController();
      return (
        <PageNavigationGuardContext.Provider value={navCtrl.register}>
          <MistRoot>
            <ToastProvider>
              <CompanyProfileSection member={false} active />
            </ToastProvider>
          </MistRoot>
        </PageNavigationGuardContext.Provider>
      );
    }
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<Harness />));

    input('联系电话', '555');
    expect(navCtrl.hasGuard()).toBe(true);

    // Workspace switch clears dirty draft and adopts new workspace revision
    const ws2State = createMistState(ctx(), 'empty');
    ws2State.settings.companyProfile = { legalName: '第二公司', phone: '002' };
    seam.value = { ...seam.value, state: ws2State, workspace: { id: 'ws-2', name: '第二公司', revision: 15 } };
    await act(async () => root!.render(<Harness />));
    expect(navCtrl.hasGuard()).toBe(false);
    expect(valueOf('联系电话')).toBe('002');

    // Edit and fail -> guard restored; retry succeeds -> guard released
    seam.value.run.mockRejectedValueOnce(new Error('保存失败'));
    input('联系电话', '666');
    await click(button('保存公司资料'));
    const blocked = vi.fn();
    act(() => navCtrl.attempt(blocked));
    expect(blocked).not.toHaveBeenCalled();
    const stayBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.trim() === '继续编辑')!;
    await click(stayBtn);

    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '666' } } },
      { expectedRevision: 15 },
    );
    expect(navCtrl.hasGuard()).toBe(false);
  });
});
