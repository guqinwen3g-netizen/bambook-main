// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MistWorkspaceScope, useMistWorkspace } from '../runtime/workspace';
import { PlatformCompanySettingsPage } from './PlatformCompanySettingsPage';
const m = vi.hoisted(() => ({ session: { sessionKey: 'one', user: { id: 'platform', displayName: '平台', platformCompany: { companyId: 'c1' } } }, read: vi.fn(), save: vi.fn() }));
vi.mock('../runtime/auth', () => ({ useMistSession: () => m.session }));
vi.mock('../runtime/platformAdmin', () => ({ platformAdminApi: { companySettings: m.read, saveCompanySettings: m.save } }));
vi.mock('./SettingsPage', () => ({ SettingsPage: () => { const value = useMistWorkspace(); const [runErr, setRunErr] = React.useState(''); return <div><span>{value.state?.settings.workspaceName}</span><span>{value.error}</span><span data-run-err>{runErr}</span><button onClick={() => void value.run({ type: 'settings.update', payload: { workspaceName: '新名称' } }).catch(() => {})}>保存</button><button onClick={() => void value.run({ type: 'settings.update', payload: { workspaceName: '锁定版本名称' } }, { expectedRevision: 3 }).catch(() => {})}>按旧版本保存</button><button onClick={() => void value.run({ type: 'settings.update', payload: { workspaceName: '无效负版本' } }, { expectedRevision: -1 }).catch(e => setRunErr(e instanceof Error ? e.message : String(e)))}>负版本保存</button><button onClick={() => void value.run({ type: 'settings.update', payload: { workspaceName: '无效小数版本' } }, { expectedRevision: 1.5 }).catch(e => setRunErr(e instanceof Error ? e.message : String(e)))}>小数版本保存</button><button onClick={() => void value.run({ type: 'settings.update', payload: { workspaceName: '无效超前版本' } }, { expectedRevision: 99 }).catch(e => setRunErr(e instanceof Error ? e.message : String(e)))}>超前版本保存</button></div>; } }));
const snapshot = (companyId: string, name: string) => ({ companyId, workspaceId: 'workspace-'+companyId, ownerId: 'company-owner', revision: 3, settings: { workspaceName: name, notifications: { qc: true, shipping: true, suggestions: false, digest: false } }, events: [] });
let root: Root, host: HTMLDivElement;
const paint = () => act(async () => root.render(<MistWorkspaceScope value={{} as any}><PlatformCompanySettingsPage /></MistWorkspaceScope>));
const settle = async () => act(async () => { await Promise.resolve(); });
beforeEach(() => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; m.session = { sessionKey: 'one', user: { id: 'platform', displayName: '平台', platformCompany: { companyId: 'c1' } } }; m.read.mockReset(); m.save.mockReset(); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
it('uses the selected company settings API and saves with the current revision', async () => {
  m.read.mockResolvedValue({ snapshot: snapshot('c1', '雾织') });
  m.save.mockImplementation(async (_id, input) => ({ snapshot: { ...snapshot('c1', '新名称'), revision: 4 }, receipt: { requestId: input.requestId, revision: 4, result: {} } }));
  await paint(); await settle(); expect(host.textContent).toContain('雾织');
  await act(async () => host.querySelector('button')!.click()); await settle();
  expect(m.save).toHaveBeenCalledWith('c1', expect.objectContaining({ expectedRevision: 3, patch: { workspaceName: '新名称' } }));
  expect(host.textContent).toContain('新名称');
});
it('discards the previous company response after switching context', async () => {
  let first: (x: any) => void = () => {}; m.read.mockReturnValueOnce(new Promise(resolve => { first = resolve; }));
  await paint(); m.session = { ...m.session, sessionKey: 'two', user: { ...m.session.user, platformCompany: { companyId: 'c2' } } };
  m.read.mockResolvedValue({ snapshot: snapshot('c2', '第二公司') }); await paint(); await settle();
  await act(async () => first({ snapshot: snapshot('c1', '旧公司') }));
  expect(host.textContent).toContain('第二公司'); expect(host.textContent).not.toContain('旧公司');
});
it('shows a read failure without making up a company workspace', async () => {
  m.read.mockRejectedValue(new Error('无权管理此公司')); await paint(); await settle();
  expect(host.textContent).toContain('无权管理此公司'); expect(host.textContent).not.toContain('雾织'); expect(m.save).not.toHaveBeenCalled();
});
it('rejects a response from a different company', async () => {
  m.read.mockResolvedValue({ snapshot: snapshot('c2', '错误公司') }); await paint(); await settle();
  expect(host.textContent).toContain('公司范围不一致'); expect(host.textContent).not.toContain('错误公司');
});
it('W82-Fix-B: guards run against synchronous double submissions', async () => {
  let finishSave!: (v: any) => void;
  let capturedInput: any;
  m.read.mockResolvedValue({ snapshot: snapshot('c1', '雾织') });
  m.save.mockImplementation((_id, input) => { capturedInput = input; return new Promise(resolve => { finishSave = resolve; }); });
  await paint(); await settle();
  const btn = host.querySelector('button')!;
  await act(async () => { btn.click(); btn.click(); });
  expect(m.save).toHaveBeenCalledTimes(1);
  await act(async () => { finishSave({ snapshot: { ...snapshot('c1', '新名称'), revision: 4 }, receipt: { requestId: capturedInput.requestId, revision: 4, result: {} } }); });
  expect(host.textContent).toContain('新名称');
});
it('W82-RT BLOCKER-2: isolates c1 -> c2 -> c1 ABA so stale save cannot unlock new save or overwrite newer snapshot', async () => {
  let finishOld!: (v: any) => void;
  let finishNew!: (v: any) => void;
  let oldInput: any;
  let newInput: any;
  m.read.mockImplementation(async (companyId: string) => ({ snapshot: snapshot(companyId, companyId === 'c1' ? '公司一' : '公司二') }));
  m.save
    .mockImplementationOnce((_id, input) => { oldInput = input; return new Promise(resolve => { finishOld = resolve; }); })
    .mockImplementationOnce((_id, input) => { newInput = input; return new Promise(resolve => { finishNew = resolve; }); });

  await paint(); await settle();
  await act(async () => { host.querySelector('button')!.click(); });
  expect(m.save).toHaveBeenCalledTimes(1);

  // c1 -> c2 -> c1
  m.session = { ...m.session, user: { ...m.session.user, platformCompany: { companyId: 'c2' } } };
  await paint(); await settle();
  m.session = { ...m.session, user: { ...m.session.user, platformCompany: { companyId: 'c1' } } };
  await paint(); await settle();

  const btn = host.querySelector('button')!;
  await act(async () => { btn.click(); });
  expect(m.save).toHaveBeenCalledTimes(2);

  // Old c1 save finishes: must NOT unlock savingRef or overwrite snapshot
  await act(async () => {
    finishOld({ snapshot: { ...snapshot('c1', '过期名称'), revision: 4 }, receipt: { requestId: oldInput.requestId, revision: 4, result: {} } });
  });
  expect(host.textContent).not.toContain('过期名称');
  await act(async () => { btn.click(); });
  expect(m.save).toHaveBeenCalledTimes(2);

  await act(async () => {
    finishNew({ snapshot: { ...snapshot('c1', '最新名称'), revision: 4 }, receipt: { requestId: newInput.requestId, revision: 4, result: {} } });
  });
  expect(host.textContent).toContain('最新名称');
});
it('W162 P1-1: preserves caller-supplied options.expectedRevision even after snapshot revision advances', async () => {
  m.read.mockResolvedValue({ snapshot: { ...snapshot('c1', '雾织'), revision: 5 } });
  m.save.mockRejectedValueOnce(new Error('revision conflict'));
  await paint(); await settle();
  const lockedBtn = [...host.querySelectorAll('button')].find(b => b.textContent === '按旧版本保存')!;
  await act(async () => { lockedBtn.click(); }); await settle();
  expect(m.save).toHaveBeenCalledWith('c1', expect.objectContaining({ expectedRevision: 3, patch: { workspaceName: '锁定版本名称' } }));
  m.save.mockClear();
  for (const label of ['负版本保存', '小数版本保存', '超前版本保存']) {
    const btn = [...host.querySelectorAll('button')].find(b => b.textContent === label)!;
    await act(async () => { btn.click(); }); await settle();
    expect(host.querySelector('[data-run-err]')?.textContent).toBe('编辑版本无效，请重新打开后核对');
    expect(m.save).not.toHaveBeenCalled();
  }
});
