// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../../components/mist/pageNavigation';
import { Nav } from '../../nav';
import { ExporterProfilePanel } from './ExporterProfilePanel';

const bridge = vi.hoisted(() => ({
  canWrite: true,
  sessionKey: 'sess-1',
  get: vi.fn(),
  update: vi.fn(),
}));

vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({
    user: { id: 'u1', displayName: '管理员', roles: ['owner'], roleLabels: [{ name: '负责人' }] },
    sessionKey: bridge.sessionKey,
    hasPermission: () => bridge.canWrite,
    hasRole: () => bridge.canWrite,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

vi.mock('../../../../../services/authHeaders', () => ({
  getAuthHeaders: () => ({ 'Content-Type': 'application/json', Authorization: 'Bearer exporter-test' }),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let attemptNav: ((fn: () => void) => void) | undefined;

function baseProfile() {
  return {
    nameEn: 'SYNTH EXPORTER LTD.',
    beneficiary: 'SYNTH EXPORTER',
    addressEn: '100 SYNTH ROAD',
    bankName: 'SYNTH BANK',
    swiftCode: 'SYNTXXXX',
    bankAddress: '200 BANK AVE',
    usdAccountNumber: '100020003000',
  };
}

function Harness() {
  const nav = usePageNavigationController();
  attemptNav = nav.attempt;
  return (
    <MistRoot>
      <ToastProvider>
        <Nav.Provider value={{ route: { view: 'settings' } as any, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
          <PageNavigationGuardContext.Provider value={nav.register}>
            <ExporterProfilePanel />
          </PageNavigationGuardContext.Provider>
        </Nav.Provider>
      </ToastProvider>
    </MistRoot>
  );
}

async function mount() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Harness />));
  await act(async () => {
    await Promise.resolve();
  });
}

async function setInput(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  bridge.canWrite = true;
  bridge.sessionKey = 'sess-1';
  bridge.get.mockReset().mockResolvedValue({ version: 1, configured: true, isDefault: false, value: baseProfile() });
  bridge.update.mockReset().mockImplementation(async ({ value }: { value: ReturnType<typeof baseProfile> }) => ({
    version: 2,
    configured: true,
    value,
  }));
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url) !== '/api/v1/config/company.exporterProfile') {
      return { ok: false, status: 404, json: async () => ({ message: 'Not Found' }) };
    }
    try {
      const method = (init?.method || 'GET').toUpperCase();
      const data = method === 'PUT'
        ? await bridge.update(init?.body ? JSON.parse(String(init.body)) : undefined)
        : await bridge.get();
      return { ok: true, status: 200, json: async () => data };
    } catch (err) {
      return {
        ok: false,
        status: (err as { status?: number })?.status ?? 400,
        json: async () => ({ message: err instanceof Error ? err.message : String(err) }),
      };
    }
  }));
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  host?.remove();
  vi.unstubAllGlobals();
});

describe('ExporterProfilePanel unsaved guard', () => {
  it('allows navigation, beforeunload and reload when clean, and intercepts when dirty', async () => {
    await mount();
    const firstInput = host.querySelector<HTMLInputElement>('input')!;
    expect(firstInput.value).toBe('SYNTH EXPORTER LTD.');

    // 干净态直接放行导航、刷新与重新读取
    const onNavClean = vi.fn();
    await act(async () => attemptNav?.(onNavClean));
    expect(onNavClean).toHaveBeenCalledTimes(1);
    const unloadClean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unloadClean);
    expect(unloadClean.defaultPrevented).toBe(false);

    await act(async () => getByRole(host, 'button', { name: '重新读取' }).click());
    expect(bridge.get).toHaveBeenCalledTimes(2);
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 修改英文名后进入脏态 -> 拦截导航、刷新和重新读取
    await setInput(firstInput, 'UPDATED EXPORTER LTD.');
    const unloadDirty = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unloadDirty);
    expect(unloadDirty.defaultPrevented).toBe(true);

    const onNavDirty = vi.fn();
    await act(async () => attemptNav?.(onNavDirty));
    expect(onNavDirty).not.toHaveBeenCalled();
    const dialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(dialog, 'button', { name: '继续编辑' }).click());
    expect(firstInput.value).toBe('UPDATED EXPORTER LTD.');

    // 点击重新读取也拦截，放弃更改离开后执行重新读取
    await act(async () => getByRole(host, 'button', { name: '重新读取' }).click());
    const reloadDialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    expect(bridge.get).toHaveBeenCalledTimes(2);
    await act(async () => getByRole(reloadDialog, 'button', { name: '放弃更改离开' }).click());
    expect(bridge.get).toHaveBeenCalledTimes(3);
  });

  it('restores guard on failed save, releases on successful save, and re-arms on subsequent edits', async () => {
    await mount();
    const firstInput = host.querySelector<HTMLInputElement>('input')!;
    const reasonArea = host.querySelector<HTMLTextAreaElement>('textarea')!;

    await setInput(firstInput, 'DRAFT EXPORTER LTD.');
    await setInput(reasonArea, '更新英文抬头');

    // 保存失败 -> restore()，仍处于脏态且拦截导航
    bridge.update.mockRejectedValueOnce(new Error('服务器保存拒绝'));
    await act(async () => getByRole(host, 'button', { name: '保存服务器配置' }).click());
    expect(host.textContent).toContain('服务器保存拒绝');
    const blockedAfterFail = vi.fn();
    await act(async () => attemptNav?.(blockedAfterFail));
    expect(blockedAfterFail).not.toHaveBeenCalled();
    const failDialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(failDialog, 'button', { name: '继续编辑' }).click());

    // 保存成功 -> release() 并同步基线，导航直接放行
    await act(async () => getByRole(host, 'button', { name: '保存服务器配置' }).click());
    const afterSaveNav = vi.fn();
    await act(async () => attemptNav?.(afterSaveNav));
    expect(afterSaveNav).toHaveBeenCalledTimes(1);
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 再次编辑后守卫仍正常生效
    await setInput(firstInput, 'SECOND EDIT LTD.');
    const blockedAgain = vi.fn();
    await act(async () => attemptNav?.(blockedAgain));
    expect(blockedAgain).not.toHaveBeenCalled();
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).not.toBeNull();
  });

  it('never arms unsaved guard for read-only accounts', async () => {
    bridge.canWrite = false;
    await mount();
    const onNav = vi.fn();
    await act(async () => attemptNav?.(onNav));
    expect(onNav).toHaveBeenCalledTimes(1);
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
  });
});
