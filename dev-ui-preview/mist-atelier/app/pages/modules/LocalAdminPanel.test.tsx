// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../../components/mist/pageNavigation';
import { applyMistCommand,createMistState } from '../../../../../server/src/shared/mistWorkspace';
import { LocalAdminPanel, validateLocalCompanyDraft, type LocalCompanyProfile } from './LocalAdminPanel';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';

const bridge = vi.hoisted(() => ({ localMode: true, sessionKey: 'local-a', workspace: null as any, run: vi.fn(), recover: vi.fn() }));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.workspace }));
vi.mock('../../runtime/auth', () => { const useMistSession = () => ({ localMode: bridge.localMode, sessionKey: bridge.sessionKey, user: { id: 'local-user', displayName: '本地经办人' } }); return { useMistSession, useOptionalMistSession: useMistSession }; });

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement, root: Root;
const profile: LocalCompanyProfile = { legalName: '实际公司', englishName: 'ACTUAL COMPANY', address: '实际中文地址', englishAddress: '', phone: '', email: 'actual@example.com', taxId: '', customsCode: '', bankName: '实际银行', bankAccount: '', swift: '', defaultCurrency: 'USD' };
function render() { act(() => root.render(<MistRoot><ToastProvider><LocalAdminPanel /></ToastProvider></MistRoot>)); }
function input(label: string, value: string) {
  const element = getByRole(host, 'textbox', { name: label }) as HTMLInputElement;
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); });
}
async function click(label: string) { await act(async () => getByRole(host, 'button', { name: label }).click()); }
beforeEach(() => {
  bridge.localMode = true; bridge.sessionKey = 'local-a'; bridge.run.mockReset().mockResolvedValue({ result: {} }); bridge.recover.mockReset().mockResolvedValue({ result: {} });
  const state = createMistState({ id: () => crypto.randomUUID(), actorName: '本地经办人', now: '2026-10-13T12:00:00Z' }, 'empty');
  Object.assign(state.settings, { companyProfile: { ...profile }, workspaceName: '本地业务空间', profileName: '本地经办人' });
  bridge.workspace = { state, workspace: { id: 'workspace-a', name: '本地业务空间' }, loading: false, saving: false, pending: null, pendingCreate: null, error: '', run: bridge.run, refresh: vi.fn(), recover: bridge.recover };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });

it('reads the active local company and preserves the original T10 layout', () => {
  render();
  expect(host.querySelector('.mist-wizard')).not.toBeNull();
  expect((getByRole(host, 'textbox', { name: '公司中文抬头' }) as HTMLInputElement).value).toBe('实际公司');
  expect(host.textContent).toContain('本地开发模式');
  expect(host.textContent).not.toContain('服务器版本');
});

it('persists normalized company and space data through settings.update', async () => {
  render(); input('公司中文抬头', '  新实际公司  '); input('公司联系邮箱', 'contact@example.com');
  await click('出口与收款'); input('常用结算币种', 'eur'); input('收款账号', 'ACTUAL-ACCOUNT');
  await click('保存资料');
  expect(bridge.run).toHaveBeenCalledWith({ type: 'settings.update', payload: expect.objectContaining({ workspaceName: '本地业务空间', profileName: '本地经办人', companyProfile: expect.objectContaining({ legalName: '新实际公司', email: 'contact@example.com', defaultCurrency: 'EUR', bankAccount: 'ACTUAL-ACCOUNT' }) }) });
  expect(host.textContent).toContain('本地公司资料已保存');
});
it('reads back the actual domain-persisted company parameters and workspace name',async()=>{let sequence=0;const context={id:()=>`admin-${++sequence}`,now:'2026-10-13T12:00:00Z',actorName:'本地经办人'};bridge.run.mockImplementation(async(command)=>{const result=applyMistCommand(bridge.workspace.state,command,context);bridge.workspace.state=result.state;return{result:result.result};});render();input('公司中文抬头','真实保存公司');await click('出口与收款');input('常用结算币种','eur');input('收款账号','ACCOUNT-01');await click('本公司');input('公司名称','真实保存空间');await click('保存资料');expect(bridge.workspace.state.settings).toMatchObject({workspaceName:'真实保存空间',companyProfile:{legalName:'真实保存公司',defaultCurrency:'EUR',bankAccount:'ACCOUNT-01'}});render();await click('公司抬头');expect((getByRole(host,'textbox',{name:'公司中文抬头'}) as HTMLInputElement).value).toBe('真实保存公司');});
it('rejects addresses above the actual backend field limit before sending',async()=>{render();input('中文联系地址','地'.repeat(501));await click('保存资料');expect(bridge.run).not.toHaveBeenCalled();expect(host.textContent).toContain('不能超过500字');});
it('preserves a dirty field while refreshing untouched company parameters',async()=>{render();input('公司中文抬头','仍在编辑的名称');bridge.workspace.state={...bridge.workspace.state,settings:{...bridge.workspace.state.settings,companyProfile:{...profile,legalName:'外部快照名称',bankName:'已更新的银行'}}};render();expect((getByRole(host,'textbox',{name:'公司中文抬头'}) as HTMLInputElement).value).toBe('仍在编辑的名称');await click('出口与收款');expect((getByRole(host,'textbox',{name:'收款银行名称'}) as HTMLInputElement).value).toBe('已更新的银行');});

it('keeps entered company information when local persistence fails', async () => {
  bridge.run.mockRejectedValue(new Error('本地磁盘写入失败'));
  render(); input('公司中文抬头', '尚未保存的公司'); await click('保存资料');
  expect(host.textContent).toContain('本地磁盘写入失败');
  expect((getByRole(host, 'textbox', { name: '公司中文抬头' }) as HTMLInputElement).value).toBe('尚未保存的公司');
  expect(host.textContent).not.toContain('本地公司资料已保存');
});

it('validates contact details before any command is sent', async () => {
  render(); input('公司联系邮箱', 'not-an-email'); await click('保存资料');
  expect(host.textContent).toContain('公司联系邮箱格式不正确'); expect(bridge.run).not.toHaveBeenCalled();
});

it('does not expose local writes in a normal server session', () => {
  bridge.localMode = false; render();
  expect(host.textContent).toContain('此资料页仅用于本机演示公司');
  expect(queryByRole(host, 'button', { name: '保存资料' })).toBeNull(); expect(bridge.run).not.toHaveBeenCalled();
});

it('uses original-request recovery while preserving input', async () => {
  bridge.workspace.pending = { requestId: 'same-request' }; render();
  expect((getByRole(host, 'button', { name: '保存资料' }) as HTMLButtonElement).disabled).toBe(true);
  await click('核对原请求'); expect(bridge.recover).toHaveBeenCalledTimes(1); expect(bridge.run).not.toHaveBeenCalled();
});

it('does not publish a stale save after changing the active local space', async () => {
  let finish!: (value: unknown) => void;
  bridge.run.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  render(); input('公司中文抬头', '旧空间未完成保存'); await click('保存资料');
  bridge.workspace = { ...bridge.workspace, workspace: { id: 'workspace-b', name: '另一家公司' }, state: { ...bridge.workspace.state, settings: { ...bridge.workspace.state.settings, workspaceName: '另一家公司', companyProfile: { ...profile, legalName: '另一公司' } } } };
  render(); await act(async () => finish({ result: {} }));
  expect((getByRole(host, 'textbox', { name: '公司中文抬头' }) as HTMLInputElement).value).toBe('另一公司');
  expect(host.textContent).not.toContain('本地公司资料已保存');
});
it('does not display an old recovery failure in another workspace',async()=>{let reject!:(error:Error)=>void;bridge.workspace.pending={requestId:'old'};bridge.recover.mockImplementation(()=>new Promise((_,no)=>{reject=no;}));render();await click('核对原请求');bridge.workspace={...bridge.workspace,pending:null,workspace:{id:'workspace-b',name:'另一家公司'}};render();await act(async()=>reject(new Error('旧空间恢复错误')));expect(host.textContent).not.toContain('旧空间恢复错误');});
it('W93 NICE: prevents duplicate concurrent recover() calls on same-tick double click',async()=>{let finish!:()=>void;bridge.workspace.pending={requestId:'same-req'};bridge.recover.mockImplementation(()=>new Promise(r=>{finish=r;}));render();const btn=getByRole(host,'button',{name:'核对原请求'});await act(async()=>{btn.click();btn.click();});expect(bridge.recover).toHaveBeenCalledTimes(1);await act(async()=>{finish();await new Promise(r=>setTimeout(r,0));});await act(async()=>btn.click());expect(bridge.recover).toHaveBeenCalledTimes(2);});
it('W93 R2: recoverSeq guards ABA workspace switch so stale failure never clobbers a new recovery',async()=>{let rejectFirst!:(err:Error)=>void;let rejectSecond!:(err:Error)=>void;bridge.workspace.pending={requestId:'req-a1'};bridge.recover.mockImplementationOnce(()=>new Promise((_,no)=>{rejectFirst=no;})).mockImplementationOnce(()=>new Promise((_,no)=>{rejectSecond=no;}));render();await click('核对原请求');expect(bridge.recover).toHaveBeenCalledTimes(1);bridge.workspace={...bridge.workspace,workspace:{id:'workspace-b',name:'另一家公司'}};render();bridge.workspace={...bridge.workspace,workspace:{id:'workspace-a',name:'本地业务空间'},pending:{requestId:'req-a2'}};render();await click('核对原请求');expect(bridge.recover).toHaveBeenCalledTimes(2);await act(async()=>{rejectFirst(new Error('旧ABA核对失败'));await new Promise(r=>setTimeout(r,0));});expect(host.textContent).not.toContain('旧ABA核对失败');await act(async()=>{rejectSecond(new Error('新核对失败'));await new Promise(r=>setTimeout(r,0));});expect(host.textContent).toContain('新核对失败');});

it('W148: locks expectedRevision on settings.update with 0 boundary, consumed/anti-regression, failure retry, and legacy undefined mock', async () => {
  // Revision 0 boundary
  bridge.workspace = { ...bridge.workspace, workspace: { id: 'workspace-a', name: '本地业务空间', revision: 0 } };
  render();
  input('公司中文抬头', '测试公司');
  bridge.run.mockRejectedValueOnce(new Error('保存失败'));
  await click('保存资料');
  expect(bridge.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'settings.update' }), { expectedRevision: 0 });
  // Failure keeps dirty input and retries with same rev 0
  bridge.run.mockResolvedValueOnce({ result: {} });
  await click('保存资料');
  expect(bridge.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'settings.update' }), { expectedRevision: 0 });

  // 0 consumed -> single-arg call until strictly > 0
  bridge.run.mockResolvedValueOnce({ revision: 6 });
  await click('保存资料');
  expect(bridge.run.mock.calls.at(-1)).toHaveLength(1);

  // Receipt revision 6 holds monotonically against prop regression to 4
  bridge.workspace = { ...bridge.workspace, workspace: { id: 'workspace-a', name: '本地业务空间', revision: 4 } };
  render();
  bridge.run.mockResolvedValueOnce({ result: {} });
  await click('保存资料');
  expect(bridge.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'settings.update' }), { expectedRevision: 6 });

  // Scope switch clears revision lock; undefined revision preserves single-arg legacy call
  bridge.workspace = { ...bridge.workspace, workspace: { id: 'workspace-b', name: '另一家公司' } };
  render();
  input('公司中文抬头', '旧mock公司');
  bridge.run.mockResolvedValueOnce({ result: {} });
  await click('保存资料');
  expect(bridge.run.mock.calls.at(-1)).toHaveLength(1);
});

it('W148-R2 BLOCKER-1: captures draftRevisionRef on first dirty edit, keeps it across background bump, and clears when reverted to baseline', async () => {
  bridge.workspace = { ...bridge.workspace, workspace: { id: 'workspace-d1', name: '本地业务空间', revision: 1 } };
  render();
  input('公司中文抬头', '编辑中公司');
  bridge.workspace = { ...bridge.workspace, workspace: { id: 'workspace-d1', name: '本地业务空间', revision: 5 } };
  render();
  bridge.run.mockRejectedValueOnce(new Error('暂时失败'));
  await click('保存资料');
  expect(bridge.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'settings.update' }), { expectedRevision: 1 });
  // Retry keeps original draft revision 1
  bridge.run.mockResolvedValueOnce({ revision: 6 });
  await click('保存资料');
  expect(bridge.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'settings.update' }), { expectedRevision: 1 });

  // Revert-to-baseline clears draftRevisionRef so next edit re-syncs to latest rev
  bridge.workspace = {
    ...bridge.workspace,
    workspace: { id: 'workspace-d1', name: '本地业务空间', revision: 7 },
    state: { ...bridge.workspace.state, settings: { ...bridge.workspace.state.settings, companyProfile: { ...profile, legalName: '编辑中公司' } } },
  };
  render();
  input('公司中文抬头', '临时修改');
  input('公司中文抬头', '编辑中公司');
  bridge.workspace = { ...bridge.workspace, workspace: { id: 'workspace-d1', name: '本地业务空间', revision: 9 } };
  render();
  input('公司中文抬头', '重新修改');
  bridge.run.mockResolvedValueOnce({ result: {} });
  await click('保存资料');
  expect(bridge.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'settings.update' }), { expectedRevision: 9 });

  // Same-act consecutive edits on two fields preserve both via functional setDraft updater
  const legalEl = getByRole(host, 'textbox', { name: '公司中文抬头' }) as HTMLInputElement;
  const emailEl = getByRole(host, 'textbox', { name: '公司联系邮箱' }) as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(legalEl, '同批公司名');
    legalEl.dispatchEvent(new Event('input', { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(emailEl, 'batch@example.com');
    emailEl.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(legalEl.value).toBe('同批公司名');
  expect(emailEl.value).toBe('batch@example.com');
});

it('W152: guards navigation and beforeunload when dirty, allows clean/reverted/saved leave, retains on failure, and re-arms on subsequent edit', async () => {
  const navSpy = vi.fn();
  function Guarded({ embedded = false }: { embedded?: boolean }) {
    const controller = usePageNavigationController();
    return (
      <MistRoot>
        <ToastProvider>
          <PageNavigationGuardContext.Provider value={controller.register}>
            <button onClick={() => controller.attempt(() => navSpy('leave'))}>离开测试</button>
            <LocalAdminPanel embedded={embedded} />
          </PageNavigationGuardContext.Provider>
        </ToastProvider>
      </MistRoot>
    );
  }
  const renderGuarded = (embedded = false) => act(async () => root.render(<Guarded embedded={embedded} />));

  // Clean state leaves immediately
  await renderGuarded();
  await click('离开测试');
  expect(navSpy).toHaveBeenCalledTimes(1);
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // Dirty -> revert to baseline -> clean leave
  input('公司中文抬头', '临时修改名称');
  input('公司中文抬头', '实际公司');
  await click('离开测试');
  expect(navSpy).toHaveBeenCalledTimes(2);
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // Dirty -> intercepted -> stay preserves value
  input('公司中文抬头', '未保存的公司名');
  const beforeUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(beforeUnload);
  expect(beforeUnload.defaultPrevented).toBe(true);
  await click('离开测试');
  expect(navSpy).toHaveBeenCalledTimes(2);
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await click('继续编辑');
  expect((getByRole(host, 'textbox', { name: '公司中文抬头' }) as HTMLInputElement).value).toBe('未保存的公司名');

  // Failed save keeps guard active
  bridge.run.mockRejectedValueOnce(new Error('写入失败'));
  await click('保存资料');
  await click('离开测试');
  expect(navSpy).toHaveBeenCalledTimes(2);
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await click('继续编辑');

  // Successful save releases guard immediately
  bridge.run.mockResolvedValueOnce({ result: {} });
  await click('保存资料');
  await click('离开测试');
  expect(navSpy).toHaveBeenCalledTimes(3);
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // Editing again re-arms guard; confirming discard proceeds
  input('公司中文抬头', '再次修改');
  await click('离开测试');
  expect(navSpy).toHaveBeenCalledTimes(3);
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await click('放弃更改离开');
  expect(navSpy).toHaveBeenCalledTimes(4);

  // Scope switch releases an actively armed guard cleanly
  await act(async () => root.unmount());
  root = createRoot(host);
  await renderGuarded();
  input('公司中文抬头', '切换前修改');
  await click('离开测试');
  expect(navSpy).toHaveBeenCalledTimes(4);
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await click('继续编辑');
  bridge.workspace = {
    ...bridge.workspace,
    workspace: { id: 'workspace-b', name: '另一家公司' },
    state: { ...bridge.workspace.state, settings: { ...bridge.workspace.state.settings, workspaceName: '另一家公司', companyProfile: { ...profile, legalName: '另一公司' } } },
  };
  await renderGuarded();
  await click('离开测试');
  expect(navSpy).toHaveBeenCalledTimes(5);
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // localMode true -> false -> true regression: disabled while non-local, re-arms on return
  input('公司中文抬头', '本地切模式前修改');
  await click('离开测试');
  expect(navSpy).toHaveBeenCalledTimes(5);
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await click('继续编辑');
  bridge.localMode = false;
  await renderGuarded();
  await click('离开测试');
  expect(navSpy).toHaveBeenCalledTimes(6);
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  bridge.localMode = true;
  await renderGuarded();
  input('公司中文抬头', '回到本地后再改');
  await click('离开测试');
  expect(navSpy).toHaveBeenCalledTimes(6);
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await click('放弃更改离开');
  expect(navSpy).toHaveBeenCalledTimes(7);

  // Embedded mode also renders guard dialog when dirty
  await act(async () => root.unmount());
  root = createRoot(host);
  await renderGuarded(true);
  input('显示姓名', '嵌入式新姓名');
  await click('离开测试');
  expect(navSpy).toHaveBeenCalledTimes(7);
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await click('放弃更改离开');
  expect(navSpy).toHaveBeenCalledTimes(8);
});

it('W162 P2-8: re-renders immediately on language switch and translates validation and FailureNotice titles', async () => {
  try {
    act(() => { setInterfaceLanguage('zh-CN'); });
    render();
    expect(host.textContent).toContain('保存资料');
    input('公司联系邮箱', 'invalid');
    await click('保存资料');
    expect(host.textContent).toContain('资料尚未保存');
    expect(host.textContent).toContain('公司联系邮箱格式不正确');

    await act(async () => {
      await ensureEnglishCatalogue();
      setInterfaceLanguage('en-US');
    });
    expect(host.textContent).toContain('Save information');
    expect(host.textContent).toContain('Data not yet saved');
    expect(host.textContent).toContain('Company Contact Email format is invalid');
    const notice = host.querySelector('.mist-banner');
    expect(notice?.textContent).toContain('Company Contact Email format is invalid');
    expect(notice?.textContent).not.toMatch(/[\u4e00-\u9fff]/);

    expect(validateLocalCompanyDraft({ workspaceName: '', profileName: 'A', profileEmail: '', ...profile })).toBe('Company name must be 1 to 120 characters');
    expect(validateLocalCompanyDraft({ workspaceName: 'W', profileName: '', profileEmail: '', ...profile })).toBe('Display name must be 1 to 120 characters');
    expect(validateLocalCompanyDraft({ workspaceName: 'W', profileName: 'A', profileEmail: '', ...profile, email: 'bad' })).toBe('Company Contact Email format is invalid');
    expect(validateLocalCompanyDraft({ workspaceName: 'W', profileName: 'A', profileEmail: '', ...profile, defaultCurrency: 'US' })).toBe('Settlement currency must be 3 English letters');
    expect(validateLocalCompanyDraft({ workspaceName: 'W', profileName: 'A', profileEmail: '', ...profile, address: 'x'.repeat(501) })).toBe('Chinese contact address cannot exceed 500 characters');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W175: sets maxLength on inputs matching backend constraints in both full and embedded modes', async () => {
  render();
  expect((getByRole(host, 'textbox', { name: '公司中文抬头' }) as HTMLInputElement).maxLength).toBe(240);
  expect((getByRole(host, 'textbox', { name: '中文联系地址' }) as HTMLInputElement).maxLength).toBe(500);
  expect((getByRole(host, 'textbox', { name: '英文联系地址' }) as HTMLInputElement).maxLength).toBe(500);
  expect((getByRole(host, 'textbox', { name: '公司联系邮箱' }) as HTMLInputElement).maxLength).toBe(240);

  await click('出口与收款');
  expect((getByRole(host, 'textbox', { name: '银行地址' }) as HTMLInputElement).maxLength).toBe(500);
  expect((getByRole(host, 'textbox', { name: '收款账号' }) as HTMLInputElement).maxLength).toBe(240);

  await click('本公司');
  expect((getByRole(host, 'textbox', { name: '公司名称' }) as HTMLInputElement).maxLength).toBe(120);
  expect((getByRole(host, 'textbox', { name: '显示姓名' }) as HTMLInputElement).maxLength).toBe(120);
  expect((getByRole(host, 'textbox', { name: '显示邮箱' }) as HTMLInputElement).maxLength).toBe(240);

  act(() => root.render(<MistRoot><ToastProvider><LocalAdminPanel embedded /></ToastProvider></MistRoot>));
  expect((getByRole(host, 'textbox', { name: '显示姓名' }) as HTMLInputElement).maxLength).toBe(120);
  expect((getByRole(host, 'textbox', { name: '显示邮箱' }) as HTMLInputElement).maxLength).toBe(240);
});
