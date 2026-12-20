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

    // 1b. Subsequent external workspace.revision update (3 -> 12) syncs expectedRevision to 12
    seam.value = { ...seam.value, workspace: { ...seam.value.workspace, revision: 12 } };
    await act(async () => paint());
    input('联系电话', '1021');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '1021' } } },
      { expectedRevision: 12 },
    );

    // 2. Receipt returns valid 0 in a monotonic baseline (workspace.revision = 0)
    act(() => root!.unmount());
    host.remove();
    const zeroState = createMistState(ctx(), 'empty');
    zeroState.settings.companyProfile = { legalName: '零版本公司', phone: '000' };
    seam.value = {
      ...seam.value,
      state: zeroState,
      workspace: { id: 'ws-zero', name: '零版本公司', revision: undefined },
      run: vi.fn(async (command: MistCommand) => {
        const next = applyMistCommand(seam.value.state, command, ctx()).state;
        seam.value = { ...seam.value, state: next };
        paint();
        return { requestId: 'r2', revision: 0, result: {} };
      }),
    };
    mount();
    input('联系电话', '103');
    await click(button('保存公司资料'));
    input('联系电话', '104');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '104' } } },
      { expectedRevision: 0 },
    );

    // 3. Receipt omits revision while workspace.revision lags at old 14 -> must NOT re-capture stale 14
    seam.value = { ...seam.value, workspace: { ...seam.value.workspace, revision: 14 } };
    await act(async () => paint());
    seam.value.run.mockImplementationOnce(async (command: MistCommand) => {
      const next = applyMistCommand(seam.value.state, command, ctx()).state;
      seam.value = { ...seam.value, state: next }; // workspace.revision stays stale at 14
      paint();
      return { requestId: 'r3', result: {} };
    });
    input('联系电话', '106');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '106' } } },
      { expectedRevision: 14 },
    );

    // Next edit/save while workspace.revision is STILL stuck at stale 14 omits expectedRevision
    seam.value.run.mockClear();
    input('联系电话', '107');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenCalledTimes(1);
    expect(seam.value.run.mock.calls[0]).toHaveLength(1);
    expect(seam.value.run.mock.calls[0][0]).toEqual({ type: 'settings.update', payload: { companyProfile: { phone: '107' } } });

    // Once workspace.revision genuinely advances to 20, next edit/save re-captures 20
    seam.value = { ...seam.value, workspace: { ...seam.value.workspace, revision: 20 } };
    await act(async () => paint());
    input('联系电话', '108');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '108' } } },
      { expectedRevision: 20 },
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

  it('recovers from 409 conflict when clicking 重新读取 by clearing dirty draft and syncing refreshed revision', async () => {
    seam.value.run.mockRejectedValueOnce(new Error('版本冲突，请重新读取'));
    seam.value.refresh = vi.fn(async () => {
      const refreshed = structuredClone(seam.value.state);
      refreshed.settings.companyProfile = { legalName: '最新公司', phone: '900' };
      seam.value = { ...seam.value, state: refreshed, workspace: { ...seam.value.workspace, revision: 9 } };
      paint();
    });
    mount();

    input('联系电话', '123');
    input('收款银行名称', '旧银行草稿');
    input('银行信息变更原因', '旧变更原因');
    await click(button('保存公司资料'));
    expect(host.textContent).toContain('版本冲突，请重新读取');

    await click(button('重新读取'));
    expect(seam.value.refresh).toHaveBeenCalledTimes(1);
    expect(valueOf('公司中文抬头')).toBe('最新公司');
    expect(valueOf('联系电话')).toBe('900');
    expect(valueOf('收款银行名称')).toBe('');
    expect(host.querySelector('textarea[aria-label="银行信息变更原因"]')).toBeNull();
    const profile = host.querySelector('[data-company-profile]');
    expect(profile).toBeTruthy();
    expect(profile!.textContent).not.toContain('公司资料未保存');
    expect(profile!.textContent).not.toContain('版本冲突，请重新读取');

    seam.value.run.mockResolvedValueOnce({ requestId: 'req-fresh', revision: 10, result: {} });
    input('联系电话', '901');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '901' } } },
      { expectedRevision: 9 },
    );
  });

  it('clears dirty and syncs expectedRevision when reverting edits back to baseline value', async () => {
    mount();
    input('联系电话', '555');
    // Revert back to baseline value ('000')
    input('联系电话', '000');

    // External push arrives with newer settings and revision 9
    const pushed = structuredClone(seam.value.state);
    pushed.settings.companyProfile = { legalName: '新抬头', phone: '800' };
    seam.value = { ...seam.value, state: pushed, workspace: { ...seam.value.workspace, revision: 9 } };
    await act(async () => paint());

    expect(valueOf('公司中文抬头')).toBe('新抬头');
    expect(valueOf('联系电话')).toBe('800');

    input('联系电话', '801');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '801' } } },
      { expectedRevision: 9 },
    );
  });

  it('ignores stale save receipt or rejection after A -> B -> A workspace switch', async () => {
    let resolveA!: (value: any) => void;
    let rejectA2!: (reason: any) => void;
    seam.value.run = vi.fn()
      .mockImplementationOnce(() => new Promise(resolve => { resolveA = resolve; }))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectA2 = reject; }));

    const stateA = createMistState(ctx(), 'empty');
    stateA.settings.companyProfile = { legalName: '公司A', phone: '100' };
    const stateB = createMistState(ctx(), 'empty');
    stateB.settings.companyProfile = { legalName: '公司B', phone: '200' };
    const stateA2 = createMistState(ctx(), 'empty');
    stateA2.settings.companyProfile = { legalName: '公司A新版', phone: '300' };

    seam.value = { ...seam.value, state: stateA, workspace: { id: 'ws-a', name: 'A', revision: 1 } };
    mount();

    // Start save in A
    input('联系电话', '111');
    await click(button('保存公司资料'));

    // Switch A -> B -> A
    seam.value = { ...seam.value, state: stateB, workspace: { id: 'ws-b', name: 'B', revision: 5 } };
    await act(async () => paint());
    seam.value = { ...seam.value, state: stateA2, workspace: { id: 'ws-a', name: 'A', revision: 8 } };
    await act(async () => paint());
    expect(valueOf('联系电话')).toBe('300');

    // Old A save resolves -> must not overwrite new A draft, saved flag, or revision
    await act(async () => { resolveA({ requestId: 'old-a', revision: 2, result: {} }); });
    expect(valueOf('联系电话')).toBe('300');
    expect(host.textContent).not.toContain('已保存');

    // Start another save in new A, switch A -> B -> A, reject old save -> must not show error in new A
    input('联系电话', '301');
    await click(button('保存公司资料'));
    seam.value = { ...seam.value, state: stateB, workspace: { id: 'ws-b', name: 'B', revision: 5 } };
    await act(async () => paint());
    seam.value = { ...seam.value, state: stateA2, workspace: { id: 'ws-a', name: 'A', revision: 9 } };
    await act(async () => paint());
    await act(async () => { rejectA2(new Error('旧请求过期错误')); });
    expect(host.textContent).not.toContain('旧请求过期错误');
    expect(valueOf('联系电话')).toBe('300');

    // New A save still sends fresh revision 9
    seam.value.run.mockResolvedValueOnce({ requestId: 'fresh-a', revision: 10, result: {} });
    input('联系电话', '302');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '302' } } },
      { expectedRevision: 9 },
    );
  });

  it('prevents revision regression for both older receipt after in-flight bump and high receipt over lagging workspace', async () => {
    // 1. In-flight external bump (9 -> 12) + older receipt (10) -> keeps 12
    let resolveSave!: (value: any) => void;
    seam.value = { ...seam.value, workspace: { ...seam.value.workspace, revision: 9 } };
    seam.value.run = vi.fn().mockImplementationOnce(() => new Promise(resolve => { resolveSave = resolve; }));
    mount();

    input('联系电话', '910');
    await click(button('保存公司资料'));
    seam.value = { ...seam.value, workspace: { ...seam.value.workspace, revision: 12 } };
    await act(async () => paint());
    await act(async () => { resolveSave({ requestId: 'older-receipt', revision: 10, result: {} }); });

    seam.value.run.mockResolvedValueOnce({ requestId: 'next-13', revision: 13, result: {} });
    input('联系电话', '911');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '911' } } },
      { expectedRevision: 12 },
    );

    // 2. High receipt (10) while workspace.revision lags at 9 -> reverting edit or saving no-change does not regress to 9
    act(() => root!.unmount());
    host.remove();
    const lagState = createMistState(ctx(), 'empty');
    lagState.settings.companyProfile = { legalName: '滞留测试', phone: '000' };
    seam.value = {
      ...seam.value,
      state: lagState,
      workspace: { id: 'ws-lag', name: '滞留测试', revision: 9 },
      run: vi.fn(async (command: MistCommand) => {
        const next = applyMistCommand(seam.value.state, command, ctx()).state;
        seam.value = { ...seam.value, state: next }; // workspace.revision stays lagging at 9
        paint();
        return { requestId: 'high-10', revision: 10, result: {} };
      }),
    };
    mount();

    input('联系电话', '111');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '111' } } },
      { expectedRevision: 9 },
    );

    // Edit then revert back to baseline ('111') and trigger no-change save -> must keep ackRevision 10
    input('联系电话', '222');
    input('联系电话', '111');
    input('联系电话', '111 ');
    await click(button('保存公司资料'));

    // Next real edit still sends expectedRevision 10 (not regressed 9)
    input('联系电话', '333');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '333' } } },
      { expectedRevision: 10 },
    );
  });

  it('shows error notice when reload refresh throws and allows retrying 重新读取', async () => {
    seam.value.run.mockRejectedValueOnce(new Error('版本冲突'));
    seam.value.refresh = vi.fn()
      .mockRejectedValueOnce(new Error('刷新网络中断'))
      .mockImplementationOnce(async () => {
        const refreshed = structuredClone(seam.value.state);
        refreshed.settings.companyProfile = { legalName: '重试成功公司', phone: '666' };
        seam.value = { ...seam.value, state: refreshed, workspace: { ...seam.value.workspace, revision: 16 } };
        paint();
      });
    mount();

    input('联系电话', '123');
    await click(button('保存公司资料'));
    await click(button('重新读取'));

    const profile = host.querySelector('[data-company-profile]');
    expect(profile).toBeTruthy();
    expect(profile!.textContent).toContain('刷新网络中断');

    await click(button('重新读取'));
    expect(seam.value.refresh).toHaveBeenCalledTimes(2);
    expect(valueOf('公司中文抬头')).toBe('重试成功公司');
    expect(valueOf('联系电话')).toBe('666');

    seam.value.run.mockResolvedValueOnce({ requestId: 'after-retry', revision: 17, result: {} });
    input('联系电话', '667');
    await click(button('保存公司资料'));
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { phone: '667' } } },
      { expectedRevision: 16 },
    );
  });
});
