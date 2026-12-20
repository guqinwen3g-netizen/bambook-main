// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByRole, queryByText } from '@testing-library/dom';
import { MistRoot } from '../../../../../components/mist';
import { ensureEnglishCatalogue, setInterfaceLanguage, uiText } from '../../../../../services/interfaceLanguage';
import type { EmailAccount } from '../../../../../server/src/shared/mistEmail';
const seam = vi.hoisted(() => ({ api: vi.fn(), session: 'owner-a', workspace: 'company-a', source: 1 }));
vi.mock('../../runtime/auth', () => ({ useMistSession: () => ({ sessionKey: seam.session }) }));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => ({ workspace: { id: seam.workspace } }), mistApiRequest: (...args: any[]) => seam.api(...args) }));
import { MailReceivingControl, MailReceivingNotice, useMailReceiving } from './MailReceiving';
let root: Root, host: HTMLDivElement;
const row = (enabled = false) => ({ accountId: 'account-a', version: 0, enabled, state: enabled ? 'waiting' : 'off', canEnable: true, canDisable: true, lastAttemptAt: null, lastSuccessAt: null, nextRunAt: null, pending: 0, error: null });
const account = () => ({ id: 'account-a', displayName: '业务邮箱', ownerId: 'owner', sourceGeneration: seam.source, credentialSet: true, example: false }) as EmailAccount;
function Fixture() { const control = useMailReceiving([account()]); return <MistRoot><MailReceivingNotice control={control}/><MailReceivingControl account={account()} control={control} locked={false}/></MistRoot>; }
const paint = () => root.render(<Fixture/>);
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; vi.clearAllMocks(); seam.session = 'owner-a'; seam.workspace = 'company-a'; seam.source = 1; localStorage.clear();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

it('saves an owner grant against the current mailbox source and never calls the receive operation from the page', async () => {
  let item = row(); seam.api.mockImplementation(async (_url: string, init: any) => {
    if (init?.method === 'PUT') { const body = JSON.parse(init.body); expect(body.sourceGeneration).toBe(1); item = { ...row(true), version: 1, lastChangeId: body.requestId } as any; return { item }; }
    return { serviceAvailable: true, items: [item] };
  });
  act(paint); await flush(); await act(async () => getByRole(host, 'switch', { name: '业务邮箱 自动收件' }).click()); await flush();
  expect((getByRole(host, 'switch') as HTMLInputElement).checked).toBe(true);
  expect(seam.api.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
  expect(seam.api.mock.calls.every(([url]) => !url.endsWith('/sync'))).toBe(true);
});
it('resolves a lost mutation response by querying its operation identity, without submitting twice', async () => {
  let item = row(); seam.api.mockImplementation(async (_url: string, init: any) => {
    if (init?.method === 'PUT') { const body = JSON.parse(init.body); item = { ...row(true), version: 1, lastChangeId: body.requestId } as any; throw Error('Response lost'); }
    return { serviceAvailable: true, items: [item] };
  });
  act(paint); await flush(); await act(async () => getByRole(host, 'switch').click()); await flush();
  expect((getByRole(host, 'switch') as HTMLInputElement).checked).toBe(true); expect(queryByText(host, '自动收件设置结果待核对')).toBeNull();
  expect(seam.api.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
});
it('retains the same operation when an unknown result requires a user retry', async () => {
  let attempts = 0, item = row(); seam.api.mockImplementation(async (_url: string, init: any) => {
    if (init?.method === 'PUT') { if (++attempts === 1) throw Error('Request lost'); const body = JSON.parse(init.body); item = { ...row(true), version: 1, lastChangeId: body.requestId } as any; return { item }; }
    return { serviceAvailable: true, items: [item] };
  });
  act(paint); await flush(); await act(async () => getByRole(host, 'switch').click()); await flush();
  expect(getByRole(host, 'switch').hasAttribute('disabled')).toBe(true); await act(async () => getByRole(host, 'button', { name: '重试' }).click()); await flush();
  const writes = seam.api.mock.calls.filter(([, init]) => init?.method === 'PUT'); expect(writes[0][1].body).toBe(writes[1][1].body);
});
it('ignores a late response after an account/session switch', async () => {
  let finish!: (value: any) => void; seam.api.mockImplementation((_url: string, init: any) => init?.method === 'PUT' ? new Promise(resolve => { finish = resolve; }) : Promise.resolve({ serviceAvailable: true, items: [{ ...row(), canEnable: seam.session === 'owner-a' }] }));
  act(paint); await flush(); await act(async () => getByRole(host, 'switch').click()); seam.session = 'member-b'; act(paint); await flush();
  await act(async () => finish({ item: { ...row(true), lastChangeId: 'old-result' } })); await flush();
  expect((getByRole(host, 'switch') as HTMLInputElement).checked).toBe(false); expect(getByRole(host, 'switch').hasAttribute('disabled')).toBe(true);
});
it('does not revoke a persistent registration when the settings drawer closes', async () => {
  seam.api.mockResolvedValue({ serviceAvailable: true, items: [row(true)] }); act(paint); await flush();
  act(() => root.render(<div>Another page</div>)); expect(seam.api.mock.calls.every(([, init]) => !init?.method)).toBe(true);
});
it('allows stopping an enabled registration while the receive service is unavailable', async () => {
  let item = row(true); seam.api.mockImplementation(async (_url: string, init: any) => {
    if (init?.method === 'PUT') { const body = JSON.parse(init.body); expect(body.enabled).toBe(false); item = { ...row(false), version: 1, lastChangeId: body.requestId } as any; return { item }; }
    return { serviceAvailable: false, items: [item] };
  });
  act(paint); await flush(); expect(getByRole(host, 'switch').hasAttribute('disabled')).toBe(false);
  await act(async () => getByRole(host, 'switch').click()); await flush(); expect((getByRole(host, 'switch') as HTMLInputElement).checked).toBe(false);
});
it('keeps a rejected setting visible after a successful status recheck', async () => {
  seam.api.mockImplementation(async (_url: string, init: any) => {
    if (init?.method === 'PUT') throw Object.assign(new Error('当前授权已失效'), { status: 403 });
    return { serviceAvailable: true, items: [row()] };
  });
  act(paint); await flush(); await act(async () => getByRole(host, 'switch').click()); await flush();
  expect(queryByText(host, '当前授权已失效')).not.toBeNull();
  expect((getByRole(host, 'switch') as HTMLInputElement).checked).toBe(false);
});
it('clears a failed status read when the user successfully checks again', async () => {
  seam.api.mockRejectedValueOnce(Error('收件状态读取失败')).mockResolvedValue({ serviceAvailable: true, items: [row()] });
  act(paint); await flush(); expect(queryByText(host, '收件状态读取失败')).not.toBeNull();
  await act(async () => getByRole(host, 'button', { name: '核对状态' }).click()); await flush();
  expect(queryByText(host, '收件状态读取失败')).toBeNull();
});
it('refreshes receiving list before enabling a newly bound account via ensureEnabled', async () => {
  let latestControl!: ReturnType<typeof useMailReceiving>;
  let bound = false;
  seam.api.mockImplementation(async (_url: string, init: any) => {
    if (init?.method === 'PUT') {
      const body = JSON.parse(init.body);
      return { item: { ...row(true), accountId: 'account-new', version: 1, lastChangeId: body.requestId } };
    }
    return { serviceAvailable: true, items: bound ? [{ ...row(false), accountId: 'account-new', version: 2 }] : [] };
  });
  function Probe() { latestControl = useMailReceiving([]); return <MistRoot><div /></MistRoot>; }
  act(() => root.render(<Probe />));
  await flush();
  expect(latestControl.page.items).toEqual([]);
  bound = true;
  let enabled = false;
  await act(async () => { enabled = await latestControl.ensureEnabled({ id: 'account-new', displayName: '新邮箱', sourceGeneration: 1 }); });
  expect(enabled).toBe(true);
  const put = seam.api.mock.calls.find(([, init]) => init?.method === 'PUT');
  expect(put).toBeDefined();
  expect(put![0]).toContain('/accounts/account-new/receiving');
  expect(JSON.parse(put![1].body)).toMatchObject({ enabled: true, version: 2, sourceGeneration: 1 });
});
it('W68-Fix-B: blocks synchronous double submit with busyRef before React re-renders', async () => {
  let latestControl!: ReturnType<typeof useMailReceiving>;
  let item = { ...row(false), accountId: 'account-sync', version: 1 };
  let finishPut!: (value: any) => void;
  seam.api.mockImplementation((_url: string, init: any) => {
    if (init?.method === 'PUT') return new Promise(resolve => { finishPut = resolve; });
    return Promise.resolve({ serviceAvailable: true, items: [item] });
  });
  const acc = { ...account(), id: 'account-sync' };
  function Probe() { latestControl = useMailReceiving([acc]); return <MistRoot><div /></MistRoot>; }
  act(() => root.render(<Probe />));
  await flush();
  await act(async () => {
    latestControl.toggle(acc, true);
    latestControl.toggle(acc, true);
  });
  expect(seam.api.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
  await act(async () => {
    const putBody = JSON.parse(seam.api.mock.calls.find(([, init]) => init?.method === 'PUT')![1].body);
    item = { ...row(true), accountId: 'account-sync', version: 2, lastChangeId: putBody.requestId } as any;
    finishPut({ item });
  });
  await flush();
  expect(latestControl.page.items.find(r => r.accountId === 'account-sync')?.enabled).toBe(true);
});
it('W116: renders off state as 已关闭 in zh-CN and Off in en-US without overriding global 已关闭', async () => {
  seam.api.mockResolvedValue({ serviceAvailable: true, items: [row(false)] });
  try {
    setInterfaceLanguage('zh-CN');
    act(paint); await flush();
    expect(queryByText(host, '已关闭')).not.toBeNull();
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    expect(queryByText(host, 'Off')).not.toBeNull();
    expect(queryByText(host, 'Closed')).toBeNull();
    expect(uiText('已关闭')).toBe('Closed');
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
  }
});
it('W122 S5: keeps pending confirmation and error intact when another account signature changes', async () => {
  const rowB = (sourceGeneration = 1) => ({ ...row(false), accountId: 'account-b', version: sourceGeneration });
  let bSource = 1;
  let bCred = false;
  seam.api.mockImplementation(async (_url: string, init: any) => {
    if (init?.method === 'PUT') throw Error('Request lost');
    return { serviceAvailable: true, items: [row(false), rowB(bSource)] };
  });
  function Multi() {
    const a = account();
    const b = { id: 'account-b', displayName: '共享邮箱', ownerId: 'owner', sourceGeneration: bSource, credentialSet: bCred, example: false } as EmailAccount;
    const control = useMailReceiving([a, b]);
    return <MistRoot><MailReceivingNotice control={control}/><MailReceivingControl account={a} control={control} locked={false}/><MailReceivingControl account={b} control={control} locked={false}/></MistRoot>;
  }
  act(() => root.render(<Multi />));
  await flush();
  await act(async () => getByRole(host, 'switch', { name: '业务邮箱 自动收件' }).click());
  await flush();
  expect(queryByText(host, '自动收件设置结果待核对')).not.toBeNull();
  expect(queryByText(host, '待核对')).not.toBeNull();
  const getsBefore = seam.api.mock.calls.filter(([, init]) => !init?.method).length;

  // Trigger account B signature change without changing session/workspace scope
  bSource = 2;
  bCred = true;
  act(() => root.render(<Multi />));
  await flush();
  const getsAfter = seam.api.mock.calls.filter(([, init]) => !init?.method).length;
  expect(getsAfter).toBeGreaterThan(getsBefore);
  expect(queryByText(host, '自动收件设置结果待核对')).not.toBeNull();
  expect(queryByText(host, '待核对')).not.toBeNull();
  expect(getByRole(host, 'button', { name: '重试' })).toBeDefined();
});
