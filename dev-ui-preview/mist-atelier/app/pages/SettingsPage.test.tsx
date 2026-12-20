// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMistState, applyMistCommand, type MistCommand } from '../../../../server/src/shared/mistWorkspace';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { AiGuideProvider, resolveGuideViewKey, useAiGuide } from '../runtime/aiGuide';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import type { Route } from '../nav';
const seam = vi.hoisted(() => ({ value: null as any, nav: null as any, session: { sessionKey: 'one', user: { id: 'owner', displayName: '认证姓名' }, hasRole: () => false, hasPermission: () => false, canAccessView: () => true } as any }));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => seam.value }));
vi.mock('../runtime/auth', () => { const useMistSession = () => seam.session; return { useMistSession, useOptionalMistSession: useMistSession }; });
vi.mock('../nav', () => ({ useNav: () => seam.nav }));
import { SettingsPage, companySection } from './SettingsPage';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined, host: HTMLElement, sequence = 0;
const ctx = () => ({ id: () => `record-${++sequence}`, now: new Date().toISOString(), actorName: '认证姓名' });
function paint() { root!.render(<MistRoot><ToastProvider><SettingsPage /></ToastProvider></MistRoot>); }
function render() { host = document.createElement('div'); document.body.append(host); root = createRoot(host); act(paint); }
function button(text: string) { const found = [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === text); expect(found).toBeDefined(); return found!; }
async function click(item: HTMLElement) { await act(async () => item.click()); }
function input(label: string, value: string) { const field = host.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`input[aria-label="${label}"],select[aria-label="${label}"],textarea[aria-label="${label}"]`)!; act(() => { if (field instanceof HTMLSelectElement) { field.value = value; field.dispatchEvent(new Event('change', { bubbles: true })); return; } Object.getOwnPropertyDescriptor(field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })); }); return field; }
async function blur(field: HTMLElement) { await act(async () => field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))); }
beforeEach(() => {
  localStorage.removeItem('bambook.device.locale');
  vi.clearAllMocks(); sequence = 0; seam.nav = null; seam.session = { sessionKey: 'one', user: { id: 'owner', displayName: '认证姓名' }, hasRole: () => false, hasPermission: () => false, canAccessView: () => true } as any;
  seam.value = { state: createMistState(ctx(), 'empty'), workspace: { id: 'workspace-one', name: '第一公司',ownerId:'owner' }, loading: false, saving: false, pending: null, error: '', refresh: vi.fn(), recover: vi.fn(),archivedWorkspaces:[],refreshArchived:vi.fn().mockResolvedValue(undefined),archiveWorkspace:vi.fn().mockResolvedValue(undefined),restoreWorkspace:vi.fn().mockResolvedValue(undefined),
    run: vi.fn(async (command: MistCommand) => { seam.value.state = applyMistCommand(seam.value.state, command, ctx()).state; paint(); return { requestId: 'request', revision: 1, result: {} }; }) };
});
afterEach(() => { if (root) act(() => root!.unmount()); host?.remove(); root = undefined; });
describe('original Mist settings with server workspace commands', () => {
  it('shows the company profile footer only in its section', async () => {
    render(); expect(button('保存公司资料')).toBeTruthy();
    await click(button('通知')); expect([...document.querySelectorAll('button')].some(button => button.textContent?.trim() === '保存公司资料')).toBe(false);
    await click(button('公司资料与单据抬头')); expect(button('保存公司资料')).toBeTruthy();
  });
  it('does not expose workspace archive or switching actions in company settings',async()=>{render();expect(host.textContent).not.toContain('回收站');expect(host.textContent).not.toContain('恢复公司');expect(seam.value.archiveWorkspace).not.toHaveBeenCalled();expect(seam.value.refreshArchived).not.toHaveBeenCalled();});

  it('keeps only company sections and no personal appearance or security controls', () => {
    render(); expect(host.querySelector('.mist-wizard')).toBeTruthy();
    const labels=[...host.querySelectorAll('.mist-vsteps button')].map(item=>item.textContent);
    expect(labels).toEqual(['公司资料与单据抬头','印章','数据访问','通知','设置记录']);
    expect(host.querySelector('[aria-label="界面语言"]')).toBeNull();
    expect(host.textContent).not.toContain('查看账号安全');
  });
  it('submits only the changed notification switch and keeps the other preferences', async () => {
    seam.value.state.settings.notifications.qc = false;
    render(); await click(button('通知')); const controls = host.querySelectorAll<HTMLInputElement>('input[role="switch"]');
    await click(controls[1]); expect(seam.value.run).toHaveBeenCalledWith({ type: 'settings.update', payload: { notifications: { shipping: false } } });
    expect(seam.value.state.settings.notifications).toEqual({ qc: false, shipping: false, suggestions: true, digest: false });
    expect(host.textContent).not.toContain('不发送邮件');
  });
  it.each(['account','appearance','security'])('redirects the old %s link to personal settings without writing company data', section => {
    seam.nav={route:{section},go:vi.fn()}; render();
    expect(seam.value.run).not.toHaveBeenCalled();
    expect(seam.nav.go).toHaveBeenCalledWith('account',undefined,{section:section==='account'?'profile':section});
    expect(host.querySelector('input[aria-label="显示姓名"]')).toBeNull();
  });
  it('retains typed edits after failed persistence and resets them on workspace replacement', async () => {
    seam.value.run.mockRejectedValue(new Error('保存失败，请重试')); render(); 
    const field = input('公司显示名称', '未保存的名称'); await blur(field);
    expect(host.querySelector<HTMLInputElement>('input[aria-label="公司显示名称"]')?.value).toBe('未保存的名称'); expect(host.textContent).toContain('保存失败，请重试');
    const state = createMistState(ctx(), 'empty'); state.settings.workspaceName = '第二公司'; seam.value = { ...seam.value, state, workspace: { id: 'workspace-two', name: '第二公司' } };
    await act(async () => paint()); expect(host.querySelector<HTMLInputElement>('input[aria-label="公司显示名称"]')?.value).toBe('第二公司'); expect(host.textContent).not.toContain('未保存的名称');
  });
  it('does not offer company deletion from security settings', async () => {render();expect(host.textContent).not.toContain('移入回收站');expect(host.textContent).not.toContain('删除公司');expect(seam.value.archiveWorkspace).not.toHaveBeenCalled();});
});

describe('workspace default currency and local-only settings',()=>{
 it('saves the currency through the complete company profile without erasing business details',async()=>{
  seam.value.state.settings.companyProfile={legalName:'公司甲',englishName:'Company A',address:'上海',englishAddress:'Shanghai',phone:'123',email:'office@example.com',taxId:'TAX',customsCode:'CUSTOMS',bankName:'银行',bankAccount:'ACCOUNT',swift:'SWIFT',defaultCurrency:'USD'};
  render();const select=host.querySelector<HTMLSelectElement>('select[aria-label="默认币种"]')!;expect(select.disabled).toBe(false);await act(async()=>{select.value='EUR';select.dispatchEvent(new Event('change',{bubbles:true}));});
  expect(seam.value.run).toHaveBeenCalledWith({type:'settings.update',payload:{companyProfile:{defaultCurrency:'EUR'}}});expect(seam.value.state.settings.companyProfile).toMatchObject({legalName:'公司甲',taxId:'TAX',swift:'SWIFT'});expect(seam.value.state.settings.companyProfile.bankAccount).toBe('ACCOUNT');expect(seam.value.state.settings.companyProfile.defaultCurrency).toBe('EUR');
 });
 it('starts with USD when the optional company profile has no currency and preserves failure feedback',async()=>{
  seam.value.run.mockRejectedValueOnce(new Error('币种保存失败'));render();const select=host.querySelector<HTMLSelectElement>('select[aria-label="默认币种"]')!;expect(select.value).toBe('USD');await act(async()=>{select.value='CNY';select.dispatchEvent(new Event('change',{bubbles:true}));});expect(host.textContent).toContain('币种保存失败');expect(seam.value.state.settings.companyProfile).toBeUndefined();
 });
 it('keeps local identity controls out of company settings',async()=>{
  seam.session={...seam.session,localMode:true} as any;render();expect(host.textContent).not.toContain('两步验证');expect(host.textContent).not.toContain('设备会话管理不适用');expect(host.textContent).not.toContain('退出所有设备');
 });
});

describe('company profile maintenance in system settings',()=>{
 const full={legalName:'示例公司',englishName:'Sample Co',address:'示例地址',englishAddress:'Sample Address',registeredAddress:'注册地址',registeredEnglishAddress:'Registered Address',phone:'000',email:'ops@example.com',taxId:'TAX-SAMPLE',customsCode:'CUS-SAMPLE',bankName:'示例银行',bankAddress:'Bank Address',bankAccount:'0000',swift:'SAMPLEXX',defaultCurrency:'USD'};
 const value=(label:string)=>host.querySelector<HTMLInputElement|HTMLSelectElement>(`input[aria-label="${label}"],select[aria-label="${label}"]`)!.value;
 const open=async()=>{render();await click(button('公司资料与单据抬头'));};
 it('shows an empty state, saves all fields with bank change reason and reads them back after a fresh mount',async()=>{
  await open();expect(host.textContent).toContain('尚未填写公司资料');
  const labels:[string,string][]=[['公司中文抬头',full.legalName],['公司英文抬头',full.englishName],['中文联系地址',full.address],['英文联系地址',full.englishAddress],['中文注册地址',full.registeredAddress],['英文注册地址',full.registeredEnglishAddress],['联系电话',full.phone],['公司联系邮箱',full.email],['税务登记编号',full.taxId],['海关登记编码',full.customsCode],['收款银行名称',full.bankName],['银行地址',full.bankAddress],['收款账号',full.bankAccount],['SWIFT / BIC',full.swift],['常用结算币种','USD']];
  for(const [label,v] of labels)input(label,v);
  // Bank fields edited -> reason field appears and is required before submit
  expect(host.querySelector('textarea[aria-label="银行信息变更原因"]')).toBeTruthy();
  await click(button('保存公司资料'));
  expect(host.textContent).toContain('修改银行信息须填写变更原因');expect(seam.value.run).not.toHaveBeenCalled();
  input('银行信息变更原因','初始化公司收款账户');
  await click(button('保存公司资料'));
  expect(seam.value.run).toHaveBeenCalledWith({type:'settings.update',payload:{companyProfile:full,bankChangeReason:'初始化公司收款账户'}});expect(seam.value.state.settings.companyProfile).toEqual(full);
  expect(host.querySelector('textarea[aria-label="银行信息变更原因"]')).toBeNull();
  act(()=>root!.unmount());host.remove();await open();for(const [label] of labels)expect(value(label)).toBe(label==='常用结算币种'?'USD':full[Object.keys(full)[labels.findIndex(x=>x[0]===label)] as keyof typeof full]);expect(host.textContent).not.toContain('尚未填写公司资料');
 });
 it('submits only the edited non-bank field without showing or requiring bankChangeReason',async()=>{
  seam.value.state.settings.companyProfile={...full};await open();input('联系电话','111');
  expect(host.querySelector('textarea[aria-label="银行信息变更原因"]')).toBeNull();
  await click(button('保存公司资料'));
  expect(seam.value.run).toHaveBeenLastCalledWith({type:'settings.update',payload:{companyProfile:{phone:'111'}}});expect(seam.value.state.settings.companyProfile).toEqual({...full,phone:'111'});
  input('常用结算币种','EUR');await click(button('保存公司资料'));expect(seam.value.state.settings.companyProfile).toEqual({...full,phone:'111',defaultCurrency:'EUR'});
 });
 it('blocks invalid email and currency with field-level guidance before sending',async()=>{
  seam.value.state.settings.companyProfile={...full};await open();input('公司联系邮箱','not-mail');await click(button('保存公司资料'));
  expect(host.textContent).toContain('name@example.com');expect(seam.value.run).not.toHaveBeenCalled();
  const currency=host.querySelector<HTMLSelectElement>('select[aria-label="常用结算币种"]')!;expect([...currency.options].map(option=>option.value).filter(Boolean).every(code=>/^[A-Z]{3}$/.test(code))).toBe(true);expect([...currency.options].some(option=>option.value==='__custom__')).toBe(false);
 });
 it('keeps the draft after a failed save and can retry it',async()=>{
  seam.value.state.settings.companyProfile={...full};seam.value.run.mockRejectedValueOnce(new Error('网络中断'));await open();input('收款银行名称','新的示例银行');input('银行信息变更原因','更换主结算行');await click(button('保存公司资料'));
  expect(host.textContent).toContain('网络中断');expect(host.textContent).toContain('公司资料未保存');expect(value('收款银行名称')).toBe('新的示例银行');expect(seam.value.state.settings.companyProfile.bankName).toBe(full.bankName);
  await click(button('保存公司资料'));expect(seam.value.state.settings.companyProfile).toEqual({...full,bankName:'新的示例银行'});
 });
 it('keeps member fields read-only and gives a short recovery path for missing company details',async()=>{
  seam.value.workspace={...seam.value.workspace,access:{role:'member'}};await open();expect(host.textContent).toContain('公司资料待补全');expect(host.textContent).toContain('请联系管理员');expect(host.textContent).toContain('只读');
  expect(host.querySelector<HTMLInputElement>('input[aria-label="公司中文抬头"]')!.disabled).toBe(true);expect([...host.querySelectorAll('button')].some(b=>b.textContent?.trim()==='保存公司资料')).toBe(false);
 });
 it('drops an unsaved draft when the account or workspace changes',async()=>{
  seam.value.state.settings.companyProfile={...full};await open();input('公司中文抬头','未保存的抬头');
  const state=createMistState(ctx(),'empty');state.settings.companyProfile={...full,legalName:'第二空间公司'};seam.value={...seam.value,state,workspace:{id:'workspace-two',name:'第二公司'}};await act(async()=>paint());
  expect(value('公司中文抬头')).toBe('第二空间公司');expect(host.textContent).not.toContain('未保存的抬头');
  seam.session={...seam.session,sessionKey:'two',user:{id:'other',displayName:'另一账号'}} as any;seam.value={...seam.value,state:createMistState(ctx(),'empty')};await act(async()=>paint());expect(value('公司中文抬头')).toBe('');
 });
 it('opens on the company section from a quotation and returns to that quotation',async()=>{
  seam.nav={route:{view:'settings',id:'quote-1',section:'company'},go:vi.fn()};render();expect(host.querySelector('[data-company-profile]')?.closest('[hidden]')).toBeNull();
  input('公司中文抬头','示例公司');await click(button('保存公司资料'));expect(seam.value.state.settings.companyProfile.legalName).toBe('示例公司');
  await click(button('返回报价'));expect(seam.nav.go).toHaveBeenCalledWith('quotations','quote-1');
 });
});

it('puts accounts, 岗位 and company settings in one page, leaves HR to its own page and hides platform management',async()=>{
 vi.stubGlobal('fetch',vi.fn(()=>new Promise(()=>{})));
 try{
  seam.session={...seam.session,hasPermission:(p:string)=>['users:admin','hr:read'].includes(p)} as any;seam.nav={route:{view:'admin-panel',section:'roles'},go:vi.fn()};render();
  expect([...host.querySelectorAll('.mist-vsteps button')].map(item=>item.textContent)).toEqual(['账号','岗位与权限','审批资格','公司资料与单据抬头','印章','数据访问','通知','设置记录','审计日志']);
  expect(host.querySelector('[data-ai-guide="admin.section.seals"]')).toBeTruthy();
  expect(host.textContent).toContain('只读');
  expect(host.querySelector('.mist-section .mist-pill')?.textContent).toBe('只读');
  expect(host.textContent).not.toContain('平台设置');expect(seam.nav.go).not.toHaveBeenCalled();
  // Consolidates legacy ExporterProfilePanel into CompanyProfileSection without duplicating exporter profile forms
  await click(button('公司资料与单据抬头'));
  expect(host.textContent).not.toContain('出口方与收款档案');
  expect(host.textContent).not.toContain('保存服务器配置');
 }finally{vi.unstubAllGlobals();}
});
it('keeps device display choices out of the company settings history',async()=>{render();await click(button('设置记录'));expect(host.textContent).not.toContain('更新列表密度');expect(host.textContent).not.toContain('外观与语言');expect(host.textContent).not.toContain('列表密度');expect(seam.value.run).not.toHaveBeenCalled();});

describe('company profile unsaved guard', () => {
  function mountWithNav() {
    let navCtrl!: ReturnType<typeof usePageNavigationController>;
    function Harness() {
      navCtrl = usePageNavigationController();
      return (
        <PageNavigationGuardContext.Provider value={navCtrl.register}>
          <MistRoot>
            <ToastProvider>
              <SettingsPage />
            </ToastProvider>
          </MistRoot>
        </PageNavigationGuardContext.Provider>
      );
    }
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<Harness />));
    return {
      attemptLeave: (fn: () => void) => act(() => navCtrl.attempt(fn)),
      hasGuard: () => navCtrl.hasGuard(),
    };
  }

  it('does not trigger on clean form or when edits are reverted back to initial snapshot', async () => {
    seam.value.state.settings.companyProfile = { legalName: '初始公司' };
    const { attemptLeave, hasGuard } = mountWithNav();
    const proceed = vi.fn();
    expect(hasGuard()).toBe(false);
    attemptLeave(proceed);
    expect(proceed).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain('离开此页面？');

    input('公司中文抬头', '已修改公司');
    expect(hasGuard()).toBe(true);
    const blocked = vi.fn();
    attemptLeave(blocked);
    expect(blocked).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('离开此页面？');
    const stayBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.trim() === '继续编辑')!;
    await click(stayBtn);

    input('公司中文抬头', '初始公司');
    expect(hasGuard()).toBe(false);
    const reverted = vi.fn();
    attemptLeave(reverted);
    expect(reverted).toHaveBeenCalledTimes(1);
  });

  it('restores guard on failed save and releases guard on successful save', async () => {
    seam.value.state.settings.companyProfile = { legalName: '初始公司' };
    seam.nav = { route: { view: 'settings', id: 'quote-9', section: 'company' }, go: vi.fn() };
    seam.value.run.mockRejectedValueOnce(new Error('服务繁忙'));
    const { attemptLeave } = mountWithNav();

    input('公司中文抬头', '新抬头');
    await click(button('保存公司资料'));
    expect(host.textContent).toContain('服务繁忙');

    // 保存失败后调用 restore()，尝试离开仍须拦截
    const afterFail = vi.fn();
    attemptLeave(afterFail);
    expect(afterFail).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('离开此页面？');
    const stayBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.trim() === '继续编辑')!;
    await click(stayBtn);

    // 再次保存成功后释放守卫，返回报价与站内导航均直接放行
    await click(button('保存公司资料'));
    expect(seam.value.state.settings.companyProfile.legalName).toBe('新抬头');
    await click(button('返回报价'));
    expect(seam.nav.go).toHaveBeenCalledWith('quotations', 'quote-9');
    expect(document.body.textContent).not.toContain('离开此页面？');
  });
});

describe('company join code fetch in localMode', () => {
  it('skips fetching /auth/companies in local standalone mode and fetches when connected to server', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ currentCompanyId: 'co-1', companies: [{ id: 'co-1', slug: 'demo-co' }] }),
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      seam.session = { ...seam.session, localMode: true };
      render();
      await act(async () => { await Promise.resolve(); });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(host.textContent).not.toContain('demo-co');

      seam.session = { ...seam.session, localMode: false, sessionKey: 'server-one' };
      await act(async () => paint());
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0][0])).toContain('/auth/companies');
      expect(host.textContent).toContain('demo-co');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('W36-NEW-1: SettingsPage vertical step route section sync, guide continuation and unsaved guard', () => {
  it('syncs route.section on step switch without pushing duplicate history for active section', async () => {
    const go = vi.fn();
    seam.nav = { route: { view: 'company-settings', section: 'profile' }, go };
    render();

    // Clicking already-active section does not push redundant navigation
    await click(button('公司资料与单据抬头'));
    expect(go).not.toHaveBeenCalled();

    // Switching to seals syncs route.section = 'seals'
    await click(button('印章'));
    expect(go).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenLastCalledWith('company-settings', undefined, { section: 'seals' });

    // Clicking seals again does not re-navigate
    await click(button('印章'));
    expect(go).toHaveBeenCalledTimes(1);

    // Switching to notify syncs route.section = 'notify'
    await click(button('通知'));
    expect(go).toHaveBeenCalledTimes(2);
    expect(go).toHaveBeenLastCalledWith('company-settings', undefined, { section: 'notify' });
  });

  it('respects useUnsavedGuard when switching sections from dirty company profile and avoids double prompt', async () => {
    seam.value.state.settings.companyProfile = { legalName: '初始公司' };
    let currentRoute: Route = { view: 'company-settings', section: 'profile' };
    let navCalls = 0;

    function StatefulApp() {
      const [route, setRoute] = React.useState<Route>(currentRoute);
      const navCtrl = usePageNavigationController();
      const go = React.useCallback((view: string, id?: string, target?: { section?: string }) => {
        navCtrl.attempt(() => {
          navCalls += 1;
          currentRoute = { view, id, ...(target ?? {}) };
          setRoute(currentRoute);
        });
      }, [navCtrl]);
      seam.nav = { route, go };
      return (
        <PageNavigationGuardContext.Provider value={navCtrl.register}>
          <MistRoot>
            <ToastProvider>
              <SettingsPage />
            </ToastProvider>
          </MistRoot>
        </PageNavigationGuardContext.Provider>
      );
    }

    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<StatefulApp />));

    // Edit company profile so form becomes dirty
    input('公司中文抬头', '未保存修改公司');
    await click(button('印章'));

    // Intercepted before changing section or route
    expect(document.body.textContent).toContain('离开此页面？');
    expect(currentRoute.section).toBe('profile');
    expect(navCalls).toBe(0);

    // Choosing stay keeps user on profile with unsaved draft intact
    const stayBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.trim() === '继续编辑')!;
    await click(stayBtn);
    expect(currentRoute.section).toBe('profile');
    expect(host.querySelector<HTMLInputElement>('input[aria-label="公司中文抬头"]')?.value).toBe('未保存修改公司');

    // Confirming leave proceeds cleanly in one shot without a second dialog and updates route.section
    await click(button('印章'));
    const leaveBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.trim() === '放弃更改离开')!;
    await click(leaveBtn);
    expect(document.body.textContent).not.toContain('离开此页面？');
    expect(currentRoute.section).toBe('seals');
    expect(navCalls).toBe(1);
    expect(host.querySelector('[data-ai-guide="admin.seals-register"]')).toBeTruthy();

    // Return to profile, edit again, leave to notify (another workspaceSection), then return to profile -> draft cleanly reset and guard re-armed
    await click(button('公司资料与单据抬头'));
    expect(currentRoute.section).toBe('profile');
    input('公司中文抬头', '二次未保存');
    await click(button('通知'));
    expect(document.body.textContent).toContain('离开此页面？');
    const leaveToNotify = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.trim() === '放弃更改离开')!;
    await click(leaveToNotify);
    expect(currentRoute.section).toBe('notify');

    await click(button('公司资料与单据抬头'));
    expect(host.querySelector<HTMLInputElement>('input[aria-label="公司中文抬头"]')?.value).toBe('初始公司');
    input('公司中文抬头', '三次未保存');
    await click(button('印章'));
    expect(document.body.textContent).toContain('离开此页面？');
  });

  it('resets CompanyProfileSection draft and re-arms unsaved guard after confirming leave via external same-page navigation', async () => {
    seam.value.state.settings.companyProfile = { legalName: '初始公司' };
    let currentRoute: Route = { view: 'company-settings', section: 'profile' };
    let externalGo!: (view: string, id?: string, target?: { section?: string }) => void;

    function StatefulApp() {
      const [route, setRoute] = React.useState<Route>(currentRoute);
      const navCtrl = usePageNavigationController();
      const go = React.useCallback((view: string, id?: string, target?: { section?: string }) => {
        navCtrl.attempt(() => {
          currentRoute = { view, id, ...(target ?? {}) };
          setRoute(currentRoute);
        });
      }, [navCtrl]);
      externalGo = go;
      seam.nav = { route, go };
      return (
        <PageNavigationGuardContext.Provider value={navCtrl.register}>
          <MistRoot>
            <ToastProvider>
              <SettingsPage />
            </ToastProvider>
          </MistRoot>
        </PageNavigationGuardContext.Provider>
      );
    }

    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<StatefulApp />));

    // Dirty profile, then trigger external same-page navigation (e.g. topbar org menu or popstate) -> intercepted by parentRegisterGuard
    input('公司中文抬头', '外部切区未保存');
    act(() => externalGo('company-settings', undefined, { section: 'notify' }));
    expect(document.body.textContent).toContain('离开此页面？');
    expect(currentRoute.section).toBe('profile');

    // Staying keeps draft intact
    const stayBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.trim() === '继续编辑')!;
    await click(stayBtn);
    expect(currentRoute.section).toBe('profile');
    expect(host.querySelector<HTMLInputElement>('input[aria-label="公司中文抬头"]')?.value).toBe('外部切区未保存');

    // Confirming leave via external navigation discards draft, switches to notify, and returning to profile shows baseline with guard re-armed
    act(() => externalGo('company-settings', undefined, { section: 'notify' }));
    const leaveBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.trim() === '放弃更改离开')!;
    await click(leaveBtn);
    expect(currentRoute.section).toBe('notify');
    expect(document.body.textContent).not.toContain('离开此页面？');

    act(() => externalGo('company-settings', undefined, { section: 'profile' }));
    expect(currentRoute.section).toBe('profile');
    expect(host.querySelector<HTMLInputElement>('input[aria-label="公司中文抬头"]')?.value).toBe('初始公司');

    // Re-editing after returning must re-arm the unsaved guard on external navigation
    input('公司中文抬头', '返回后再次修改');
    act(() => externalGo('company-settings', undefined, { section: 'notify' }));
    expect(document.body.textContent).toContain('离开此页面？');
    expect(currentRoute.section).toBe('profile');
  });

  it('continues rainbow AI guide from company-settings:profile to company-settings:seals and highlights admin.seals-register', async () => {
    const originalRaf = window.requestAnimationFrame;
    const originalCaf = window.cancelAnimationFrame;
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    window.requestAnimationFrame = (cb: FrameRequestCallback) => window.setTimeout(() => cb(performance.now()), 0);
    window.cancelAnimationFrame = (id: number) => window.clearTimeout(id);
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.closest('[hidden]')) return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0, toJSON() {} } as DOMRect;
      return { x: 20, y: 20, width: 120, height: 36, top: 20, left: 20, bottom: 56, right: 140, toJSON() {} } as DOMRect;
    };

    try {
      let currentRoute: Route = { view: 'company-settings', section: 'profile' };
      let startGuideFn: ((steps: readonly { target: string; title: string; tip: string }[]) => boolean) | null = null;

      function GuideStarter() {
        const guide = useAiGuide();
        startGuideFn = guide.startGuide;
        return null;
      }

      function GuideHarness() {
        const [route, setRoute] = React.useState<Route>(currentRoute);
        const navCtrl = usePageNavigationController();
        const go = React.useCallback((view: string, id?: string, target?: { section?: string }) => {
          navCtrl.attempt(() => {
            currentRoute = { view, id, ...(target ?? {}) };
            setRoute(currentRoute);
          });
        }, [navCtrl]);
        seam.nav = { route, go };
        const guideView = resolveGuideViewKey(route);
        return (
          <PageNavigationGuardContext.Provider value={navCtrl.register}>
            <MistRoot>
              <ToastProvider>
                <AiGuideProvider scopeKey="w37-seals-guide" currentView={guideView}>
                  <GuideStarter />
                  <SettingsPage />
                </AiGuideProvider>
              </ToastProvider>
            </MistRoot>
          </PageNavigationGuardContext.Provider>
        );
      }

      host = document.createElement('div');
      document.body.append(host);
      root = createRoot(host);
      act(() => root!.render(<GuideHarness />));

      // Start guide on company-settings:profile pointing at admin.section.seals
      await act(async () => {
        expect(startGuideFn?.([{ target: 'admin.section.seals', title: '进入印章管理', tip: '切换到公司印章板块' }])).toBe(true);
      });

      // Clicking the left seals step updates route.section to 'seals' and smoothly continues to admin.seals-register
      const sealStep = host.querySelector<HTMLButtonElement>('[data-ai-guide="admin.section.seals"]')!;
      expect(sealStep).toBeTruthy();
      await click(sealStep);
      await act(async () => { await new Promise(r => setTimeout(r, 30)); });

      expect(currentRoute.section).toBe('seals');
      expect(resolveGuideViewKey(currentRoute)).toBe('company-settings:seals');
      expect(host.querySelector('[data-ai-guide="admin.seals-register"]')).toBeTruthy();
      expect(document.body.textContent).toContain('登记公司电子章');
    } finally {
      window.requestAnimationFrame = originalRaf;
      window.cancelAnimationFrame = originalCaf;
      HTMLElement.prototype.getBoundingClientRect = originalRect;
    }
  });
});

describe('W46 Track C: companySection legacy deep-link priority', () => {
  it('resolves explicit legacy section mappings before falling back to id -> accounts', () => {
    expect(companySection('settings', 'company', 'q-1')).toBe('profile');
    expect(companySection('settings', 'workspace', 'q-1')).toBe('access');
    expect(companySection('settings', 'notify', 'q-1')).toBe('notify');
    expect(companySection('settings', 'activity', 'q-1')).toBe('activity');
    expect(companySection('settings', 'profile', 'q-1')).toBe('profile');
    expect(companySection('settings', undefined, 'user-1')).toBe('accounts');
    expect(companySection('settings', undefined, undefined)).toBeUndefined();
  });

  it('opens company profile instead of accounts when navigated with legacy section=company and a stale id', () => {
    seam.session = { ...seam.session, hasPermission: (p: string) => p === 'users:manage' };
    seam.nav = { route: { view: 'settings', id: 'q-1', section: 'company' } as Route, go: vi.fn() };
    render();
    expect(button('保存公司资料')).toBeTruthy();
    expect(host.querySelector('input[aria-label="公司中文抬头"]')).toBeTruthy();
  });
});

describe('W67-Fix-D: SettingsPage workspaceName guard, workspace.error visibility and activity table formatting', () => {
  it('guards unsaved workspaceName edits when switching sections or navigating away, and clears after confirm leave or revert', async () => {
    let currentRoute: Route = { view: 'company-settings', section: 'profile' };
    let navCtrl!: ReturnType<typeof usePageNavigationController>;

    function StatefulApp() {
      const [route, setRoute] = React.useState<Route>(currentRoute);
      navCtrl = usePageNavigationController();
      const go = React.useCallback((view: string, id?: string, target?: { section?: string }) => {
        navCtrl.attempt(() => {
          currentRoute = { view, id, ...(target ?? {}) };
          setRoute(currentRoute);
        });
      }, [navCtrl]);
      seam.nav = { route, go };
      return (
        <PageNavigationGuardContext.Provider value={navCtrl.register}>
          <MistRoot>
            <ToastProvider>
              <SettingsPage />
            </ToastProvider>
          </MistRoot>
        </PageNavigationGuardContext.Provider>
      );
    }

    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<StatefulApp />));

    const originalName = seam.value.state.settings.workspaceName;
    input('公司显示名称', '临时修改名称');
    expect(navCtrl.hasGuard()).toBe(true);

    // Clicking another section intercepts before losing the edit
    await click(button('通知'));
    expect(document.body.textContent).toContain('离开此页面？');
    expect(currentRoute.section).toBe('profile');

    // Staying preserves typed draft
    const stayBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.trim() === '继续编辑')!;
    await click(stayBtn);
    expect(host.querySelector<HTMLInputElement>('input[aria-label="公司显示名称"]')?.value).toBe('临时修改名称');

    // Reverting to baseline disarms guard
    input('公司显示名称', originalName);
    expect(navCtrl.hasGuard()).toBe(false);

    // Failed save keeps edit dirty and guarded
    seam.value.run.mockRejectedValueOnce(new Error('名称保存失败'));
    input('公司显示名称', '失败保留名称');
    await blur(host.querySelector<HTMLInputElement>('input[aria-label="公司显示名称"]')!);
    expect(host.textContent).toContain('名称保存失败');
    await click(button('通知'));
    expect(document.body.textContent).toContain('离开此页面？');

    const leaveBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.trim() === '放弃更改离开')!;
    await click(leaveBtn);
    expect(currentRoute.section).toBe('notify');
    expect(document.body.textContent).not.toContain('离开此页面？');

    await click(button('公司资料与单据抬头'));
    expect(host.querySelector<HTMLInputElement>('input[aria-label="公司显示名称"]')?.value).toBe(originalName);
    expect(navCtrl.hasGuard()).toBe(false);
  });

  it('shows workspace.error on seals section without duplicating on local section', async () => {
    seam.session = { ...seam.session, localMode: true };
    seam.value = { ...seam.value, error: '公司工作区读取异常' };
    render();
    expect(host.textContent).toContain('公司工作区读取异常');

    await click(button('印章'));
    expect(host.textContent).toContain('公司工作区读取异常');
    expect(host.querySelectorAll('[role="alert"]').length).toBeGreaterThanOrEqual(1);

    await click(button('本机设置'));
    const matches = (host.textContent?.match(/公司工作区读取异常/g) ?? []).length;
    expect(matches).toBe(1);
  });

  it('formats settings activity event text via businessEventText and sets minWidth scroll wrapper', async () => {
    seam.value.state.events.push(
      {
        id: 'evt-1',
        entityType: 'settings',
        entityId: 'settings',
        at: '2026-12-01T08:00:00Z',
        actor: '测试人',
        text: '保存条目专业核算 STYLE-UNIT-1 / 00000000-0000-0000-0000-000000000001（人工依据，成本待审批核实）',
      },
      {
        id: 'evt-2',
        entityType: 'settings',
        entityId: 'settings',
        at: '2026-12-01T08:05:00Z',
        actor: '测试人',
        text: 'market.quotation.status',
      },
    );
    render();
    await click(button('设置记录'));
    expect(host.querySelector('.mist-table-scroll')).toBeTruthy();
    expect(host.textContent).toContain('保存条目核算 STYLE-UNIT-1');
    expect(host.textContent).not.toContain('00000000-0000-0000-0000-000000000001');
    expect(host.textContent).toContain('更新报价状态');
    expect(host.textContent).not.toContain('market.quotation.status');
  });

  it('W118: paginates settings activity beyond 100 events (105 -> 6 pages, page 6 has 5 rows), resets on scope switch, and reacts to language switch', async () => {
    const events105 = Array.from({ length: 105 }, (_, i) => ({
      id: `evt-pg-${i + 1}`,
      entityType: 'settings' as const,
      entityId: 'settings',
      at: new Date(Date.UTC(2026, 11, 1, 8, i, 0)).toISOString(),
      actor: '测试人',
      text: `变更条目-${String(i + 1).padStart(3, '0')}`,
    }));
    seam.value.state.events.push(...events105);
    try {
      setInterfaceLanguage('zh-CN');
      render();
      await click(button('设置记录'));
      const dataRows = () => [...host.querySelectorAll('.mist-table .mist-tr')];
      expect(dataRows()).toHaveLength(20);
      expect(host.textContent).toContain('1 / 6');
      expect(host.textContent).toContain('变更条目-001');

      for (let i = 0; i < 5; i++) {
        const nextBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label') === '下一页')!;
        await click(nextBtn);
      }
      expect(host.textContent).toContain('6 / 6');
      expect(dataRows()).toHaveLength(5);
      expect(host.textContent).toContain('变更条目-101');
      expect(host.textContent).toContain('变更条目-105');

      // Live language switch immediately re-renders SettingsPage
      await act(async () => {
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });
      expect(host.textContent).toContain('Company Settings Change Log');
      expect(host.textContent).toContain('6 / 6');

      // Workspace switch resets pagination back to page 1
      await act(async () => {
        seam.value = { ...seam.value, workspace: { ...seam.value.workspace, id: 'workspace-two' } };
        paint();
      });
      expect(host.textContent).toContain('1 / 6');
      expect(dataRows()).toHaveLength(20);
      expect(host.textContent).toContain('变更条目-001');

      // Session switch also resets pagination back to page 1
      await click([...host.querySelectorAll<HTMLButtonElement>('button')].find(b => /下一页|Next page/i.test(b.getAttribute('aria-label') || ''))!);
      expect(host.textContent).toContain('2 / 6');
      await act(async () => {
        seam.session = { ...seam.session, sessionKey: 'two' };
        paint();
      });
      expect(host.textContent).toContain('1 / 6');
      expect(dataRows()).toHaveLength(20);

      // <= 20 records hide pagination footer
      await act(async () => {
        seam.value = { ...seam.value, state: { ...seam.value.state, events: events105.slice(0, 20) } };
        paint();
      });
      expect(dataRows()).toHaveLength(20);
      expect([...host.querySelectorAll<HTMLButtonElement>('button')].find(b => /下一页|Next page/i.test(b.getAttribute('aria-label') || ''))).toBeUndefined();
    } finally {
      act(() => { setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W123-S13: clears workspaceName dirty state after saving trimmed value and chains all section guards', async () => {
    let currentRoute: Route = { view: 'company-settings', section: 'profile' };
    let navCtrl!: ReturnType<typeof usePageNavigationController>;

    function StatefulApp() {
      const [route, setRoute] = React.useState<Route>(currentRoute);
      navCtrl = usePageNavigationController();
      const go = React.useCallback((view: string, id?: string, target?: { section?: string }) => {
        navCtrl.attempt(() => {
          currentRoute = { view, id, ...(target ?? {}) };
          setRoute(currentRoute);
        });
      }, [navCtrl]);
      seam.nav = { route, go };
      return (
        <PageNavigationGuardContext.Provider value={navCtrl.register}>
          <MistRoot>
            <ToastProvider>
              <SettingsPage />
            </ToastProvider>
          </MistRoot>
        </PageNavigationGuardContext.Provider>
      );
    }

    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<StatefulApp />));

    // Edit with surrounding whitespace and save via blur; server echoes trimmed value
    seam.value.run.mockImplementationOnce(async () => {
      seam.value = { ...seam.value, state: { ...seam.value.state, settings: { ...seam.value.state.settings, workspaceName: '修剪后名称' } } };
      return { result: {} };
    });
    input('公司显示名称', '  修剪后名称  ');
    await blur(host.querySelector<HTMLInputElement>('input[aria-label="公司显示名称"]')!);
    expect(seam.value.run).toHaveBeenCalledWith({ type: 'settings.update', payload: { workspaceName: '修剪后名称' } });
    await act(async () => root!.render(<StatefulApp />));

    // Guard must clear cleanly after saving trimmed value
    await click(button('通知'));
    expect(document.body.textContent).not.toContain('离开此页面？');
    expect(currentRoute.section).toBe('notify');

    // Return to profile, dirty BOTH workspaceName (SettingsUnsavedBridge) and companyProfile legalName (公司中文抬头)
    await click(button('公司资料与单据抬头'));
    input('公司显示名称', '未保存名称');
    const legalInput = host.querySelector<HTMLInputElement>('input[aria-label="公司中文抬头"]');
    expect(legalInput).not.toBeNull();
    input('公司中文抬头', '未保存抬头');
    expect(navCtrl.hasGuard()).toBe(true);

    // Clicking another section opens the single aggregated dialog; canceling preserves BOTH drafts and keeps guard active
    await click(button('通知'));
    expect(document.body.textContent).toContain('离开此页面？');
    expect(currentRoute.section).toBe('profile');
    const stayBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.trim() === '继续编辑')!;
    await click(stayBtn);
    expect(host.querySelector<HTMLInputElement>('input[aria-label="公司显示名称"]')?.value).toBe('未保存名称');
    expect(host.querySelector<HTMLInputElement>('input[aria-label="公司中文抬头"]')?.value).toBe('未保存抬头');
    expect(navCtrl.hasGuard()).toBe(true);

    // Attempting to leave again MUST still intercept (no stale suppressedRef)
    await click(button('通知'));
    expect(document.body.textContent).toContain('离开此页面？');
    const leaveBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.trim() === '放弃更改离开')!;
    await click(leaveBtn);

    // Confirming leave once must navigate directly without secondary interception; route and UI agree
    expect(currentRoute.section).toBe('notify');
    expect(document.body.textContent).not.toContain('离开此页面？');
    await click(button('公司资料与单据抬头'));
    expect(host.querySelector<HTMLInputElement>('input[aria-label="公司显示名称"]')?.value).toBe('修剪后名称');
    expect(navCtrl.hasGuard()).toBe(false);
  });
});

describe('W138-Pack-F: SettingsPage settings.update expectedRevision optimistic lock', () => {
  it('keeps initial expectedRevision across background revision bumps and failed saves, then advances to receipt revision on success', async () => {
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 3 },
    };
    render();

    // Edit workspaceName at revision 3, then simulate background sync bumping revision to 7
    const field = input('公司显示名称', '并发编辑名称');
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 7 },
    };
    await act(async () => paint());

    // First save fails -> must send stale expectedRevision 3 and keep it for retry
    seam.value.run.mockRejectedValueOnce(new Error('版本冲突，请重试'));
    await blur(field);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { workspaceName: '并发编辑名称' } },
      { expectedRevision: 3 },
    );
    expect(host.textContent).toContain('版本冲突，请重试');

    // Retry while background revision is even higher (9) -> still sends 3, succeeds with receipt revision 10
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 9 },
    };
    await act(async () => paint());
    seam.value.run.mockImplementationOnce(async (command: MistCommand) => {
      seam.value.state = applyMistCommand(seam.value.state, command, ctx()).state;
      return { requestId: 'req-ok', revision: 10, result: {} };
    });
    await blur(host.querySelector<HTMLInputElement>('input[aria-label="公司显示名称"]')!);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { workspaceName: '并发编辑名称' } },
      { expectedRevision: 3 },
    );

    // Subsequent settings.update advances to receipt revision 10
    await click(button('通知'));
    const controls = host.querySelectorAll<HTMLInputElement>('input[role="switch"]');
    seam.value.run.mockImplementationOnce(async (command: MistCommand) => {
      seam.value.state = applyMistCommand(seam.value.state, command, ctx()).state;
      return { requestId: 'req-notify', revision: 11, result: {} };
    });
    await click(controls[0]);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { notifications: { qc: false } } },
      { expectedRevision: 10 },
    );
  });

  it('captures revision 0 without treating it as falsy, clears when receipt omits revision, and resets on workspace switch', async () => {
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 0 },
    };
    render();

    // Edit at revision 0, then bump background revision to 2
    const field = input('公司显示名称', '零版本名称');
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 2 },
    };
    await act(async () => paint());

    // Save succeeds without receipt.revision -> clears lock so next save re-captures current revision (2)
    seam.value.run.mockImplementationOnce(async (command: MistCommand) => {
      seam.value.state = applyMistCommand(seam.value.state, command, ctx()).state;
      return { result: {} };
    });
    await blur(field);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { workspaceName: '零版本名称' } },
      { expectedRevision: 0 },
    );

    // Next edit captures refreshed workspace revision 2
    await act(async () => paint());
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="默认币种"]')!;
    await act(async () => {
      select.value = 'EUR';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { defaultCurrency: 'EUR' } } },
      { expectedRevision: 2 },
    );

    // Switch to a new workspace at revision 0 -> old lock is discarded and 0 is captured
    const nextState = createMistState(ctx(), 'empty');
    nextState.settings.workspaceName = '第二公司';
    seam.value = {
      ...seam.value,
      state: nextState,
      workspace: { id: 'workspace-two', name: '第二公司', ownerId: 'owner', revision: 0 },
    };
    await act(async () => paint());
    const nextField = input('公司显示名称', '新空间名称');
    await blur(nextField);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { workspaceName: '新空间名称' } },
      { expectedRevision: 0 },
    );
  });

  it('syncs expectedRevision on clean state when external refresh advances revision (notify, currency, workspaceName)', async () => {
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 3 },
    };
    render();

    // No local edit -> external refresh updates settings and pushes revision to 5
    const refreshed = createMistState(ctx(), 'empty');
    refreshed.settings.workspaceName = '外部更新名称';
    seam.value = {
      ...seam.value,
      state: refreshed,
      workspace: { ...seam.value.workspace, revision: 5 },
    };
    await act(async () => paint());

    // Direct notify switch must use 5, not stale 3
    await click(button('通知'));
    const controls = host.querySelectorAll<HTMLInputElement>('input[role="switch"]');
    seam.value.run.mockImplementationOnce(async (command: MistCommand) => {
      seam.value.state = applyMistCommand(seam.value.state, command, ctx()).state;
      seam.value = { ...seam.value, workspace: { ...seam.value.workspace, revision: 6 } };
      return { requestId: 'r-notify', revision: 6, result: {} };
    });
    await click(controls[0]);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { notifications: { qc: false } } },
      { expectedRevision: 5 },
    );

    // Another external refresh bumps revision to 8 -> currency change uses 8
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 8 },
    };
    await click(button('公司资料与单据抬头'));
    await act(async () => paint());
    seam.value.run.mockImplementationOnce(async (command: MistCommand) => {
      seam.value.state = applyMistCommand(seam.value.state, command, ctx()).state;
      seam.value = { ...seam.value, workspace: { ...seam.value.workspace, revision: 9 } };
      return { requestId: 'r-cur', revision: 9, result: {} };
    });
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="默认币种"]')!;
    await act(async () => {
      select.value = 'EUR';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { defaultCurrency: 'EUR' } } },
      { expectedRevision: 8 },
    );

    // External bump to 11 before editing workspaceName -> save uses 11
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 11 },
    };
    await act(async () => paint());
    const nameInput = input('公司显示名称', '最新基准名称');
    await blur(nameInput);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { workspaceName: '最新基准名称' } },
      { expectedRevision: 11 },
    );
  });

  it('keeps receipt revision when workspace.revision lags behind, then follows later external revision pushes', async () => {
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 9 },
    };
    render();

    // First save succeeds with receipt.revision=10 while workspace.revision lags at 9
    seam.value.run.mockImplementationOnce(async (command: MistCommand) => {
      seam.value.state = applyMistCommand(seam.value.state, command, ctx()).state;
      return { requestId: 'r-10', revision: 10, result: {} };
    });
    const field = input('公司显示名称', '推进名称');
    await blur(field);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { workspaceName: '推进名称' } },
      { expectedRevision: 9 },
    );

    // Re-render while workspace.revision is still 9 -> must NOT regress to 9, keeps 10
    await act(async () => paint());
    await click(button('通知'));
    const controls = host.querySelectorAll<HTMLInputElement>('input[role="switch"]');
    seam.value.run.mockImplementationOnce(async (command: MistCommand) => {
      seam.value.state = applyMistCommand(seam.value.state, command, ctx()).state;
      return { requestId: 'r-11', revision: 11, result: {} };
    });
    await click(controls[0]);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { notifications: { qc: false } } },
      { expectedRevision: 10 },
    );

    // External push advances workspace.revision to 12 -> next save uses 12
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 12 },
    };
    await act(async () => paint());
    await click(controls[1]);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { notifications: { shipping: false } } },
      { expectedRevision: 12 },
    );
  });

  it('re-syncs expectedRevision after resetWorkspaceName discards a dirty draft', async () => {
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 3 },
    };
    let currentRoute: Route = { view: 'company-settings', section: 'profile' };
    function StatefulApp() {
      const [route, setRoute] = React.useState<Route>(currentRoute);
      const navCtrl = usePageNavigationController();
      const go = React.useCallback((view: string, id?: string, target?: { section?: string }) => {
        navCtrl.attempt(() => {
          currentRoute = { view, id, ...(target ?? {}) };
          setRoute(currentRoute);
        });
      }, [navCtrl]);
      seam.nav = { route, go };
      return (
        <PageNavigationGuardContext.Provider value={navCtrl.register}>
          <MistRoot>
            <ToastProvider>
              <SettingsPage />
            </ToastProvider>
          </MistRoot>
        </PageNavigationGuardContext.Provider>
      );
    }
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<StatefulApp />));

    // Dirty at revision 3, external push advances revision to 6
    input('公司显示名称', '被放弃的名称');
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 6 },
    };
    await act(async () => root!.render(<StatefulApp />));

    // Switch section and confirm leave -> triggers resetWorkspaceName(), syncing lock to 6
    await click(button('通知'));
    const leaveBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.trim() === '放弃更改离开')!;
    await click(leaveBtn);

    // Return to profile, edit and save -> must send expectedRevision 6
    await click(button('公司资料与单据抬头'));
    const nextField = input('公司显示名称', '重新编辑的名称');
    await blur(nextField);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { workspaceName: '重新编辑的名称' } },
      { expectedRevision: 6 },
    );
  });

  it('uses refreshed revision after a clean 409 conflict on notify/saveCurrency (in-flight bump and retry button)', async () => {
    const refresh = vi.fn(async () => {
      seam.value = {
        ...seam.value,
        workspace: { ...seam.value.workspace, revision: 7 },
      };
    });
    seam.value = {
      ...seam.value,
      refresh,
      workspace: { ...seam.value.workspace, revision: 3 },
    };
    render();
    await click(button('通知'));
    const controls = host.querySelectorAll<HTMLInputElement>('input[role="switch"]');

    // Scenario A: in-flight bump to 5 during a failing notify save -> immediate retry uses 5
    let rejectInFlight!: (err: Error) => void;
    seam.value.run.mockImplementationOnce(() => new Promise((_, reject) => { rejectInFlight = reject; }));
    await click(controls[0]);
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 5 },
    };
    await act(async () => paint());
    await act(async () => { rejectInFlight(new Error('409 冲突')); });
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { notifications: { qc: false } } },
      { expectedRevision: 3 },
    );
    await click(controls[0]);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { notifications: { qc: false } } },
      { expectedRevision: 5 },
    );

    // Scenario B: FailureNotice retry refreshes revision to 7 -> saveCurrency uses 7
    await click(button('公司资料与单据抬头'));
    seam.value.run.mockRejectedValueOnce(new Error('409 币种冲突'));
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="默认币种"]')!;
    await act(async () => {
      select.value = 'CNY';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await click(button('重新读取'));
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => paint());
    await act(async () => {
      select.value = 'EUR';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { companyProfile: { defaultCurrency: 'EUR' } } },
      { expectedRevision: 7 },
    );
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5, undefined])(
    'omits expectedRevision when workspace.revision is invalid (%s)',
    async invalidRevision => {
      seam.value = {
        ...seam.value,
        workspace: { ...seam.value.workspace, revision: invalidRevision },
      };
      render();
      await click(button('通知'));
      const controls = host.querySelectorAll<HTMLInputElement>('input[role="switch"]');
      await click(controls[0]);
      expect(seam.value.run).toHaveBeenCalledTimes(1);
      expect(seam.value.run.mock.calls[0]).toHaveLength(1);
      expect(seam.value.run.mock.calls[0][0]).toEqual({
        type: 'settings.update',
        payload: { notifications: { qc: false } },
      });
    },
  );

  it('ignores stale pending receipt after switching workspace scope', async () => {
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 3 },
    };
    render();
    let resolveStale!: (value: unknown) => void;
    seam.value.run.mockImplementationOnce(() => new Promise(resolve => { resolveStale = resolve; }));
    const field = input('公司显示名称', '旧空间名称');
    await blur(field);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { workspaceName: '旧空间名称' } },
      { expectedRevision: 3 },
    );

    // Switch to workspace-two at revision 0 while first save is still pending
    const nextState = createMistState(ctx(), 'empty');
    nextState.settings.workspaceName = '新空间';
    seam.value = {
      ...seam.value,
      state: nextState,
      workspace: { id: 'workspace-two', name: '新空间', ownerId: 'owner', revision: 0 },
    };
    await act(async () => paint());

    // Old workspace receipt resolves late with revision 99 -> must NOT pollute workspace-two
    await act(async () => {
      resolveStale({ requestId: 'stale-req', revision: 99, result: {} });
    });

    const nextField = input('公司显示名称', '新空间已改名');
    await blur(nextField);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { workspaceName: '新空间已改名' } },
      { expectedRevision: 0 },
    );
  });

  it('prevents older receipt revision from regressing past in-flight bump when clean, and pins receipt revision when still dirty', async () => {
    // Subcase A: clean after save -> in-flight push to 12 beats older receipt 10
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 9 },
    };
    render();
    let resolveFirst!: (value: unknown) => void;
    seam.value.run.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }));
    const field = input('公司显示名称', '飞行中名称');
    await blur(field);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { workspaceName: '飞行中名称' } },
      { expectedRevision: 9 },
    );

    // Background pushes workspace.revision to 12 while save is in flight
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 12 },
    };
    await act(async () => paint());

    // Older receipt 10 returns -> clean state keeps Math.max(10, 12) = 12
    await act(async () => {
      seam.value = {
        ...seam.value,
        state: applyMistCommand(seam.value.state, { type: 'settings.update', payload: { workspaceName: '飞行中名称' } }, ctx()).state,
      };
      resolveFirst({ requestId: 'r-old', revision: 10, result: {} });
    });
    await act(async () => paint());
    await click(button('通知'));
    const controls = host.querySelectorAll<HTMLInputElement>('input[role="switch"]');
    await click(controls[0]);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { notifications: { qc: false } } },
      { expectedRevision: 12 },
    );

    // Subcase B: user continues typing while save is in flight -> remains dirty and pins receipt revision 10
    act(() => root!.unmount());
    host.remove();
    seam.value = {
      ...seam.value,
      state: createMistState(ctx(), 'empty'),
      workspace: { id: 'workspace-one', name: '第一公司', ownerId: 'owner', revision: 9 },
    };
    seam.value.run.mockClear();
    render();
    let resolveSecond!: (value: unknown) => void;
    seam.value.run.mockImplementationOnce(() => new Promise(resolve => { resolveSecond = resolve; }));
    const dirtyField = input('公司显示名称', '第一次输入');
    await blur(dirtyField);

    // While in flight, background pushes to 12 AND user types a newer value
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 12 },
    };
    await act(async () => paint());
    input('公司显示名称', '飞行中继续输入');

    // Receipt 10 returns -> dirty state remains anchored at 10 (not bumped to 12)
    await act(async () => {
      resolveSecond({ requestId: 'r-dirty', revision: 10, result: {} });
    });
    await blur(host.querySelector<HTMLInputElement>('input[aria-label="公司显示名称"]')!);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { workspaceName: '飞行中继续输入' } },
      { expectedRevision: 10 },
    );
  });

  it('omits expectedRevision when clean revision transitions 9 -> undefined, then recaptures 0 on undefined -> 0', async () => {
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 9 },
    };
    render();

    // 9 -> undefined: clean sync clears lock and omits expectedRevision
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: undefined },
    };
    await act(async () => paint());
    await click(button('通知'));
    const controls = host.querySelectorAll<HTMLInputElement>('input[role="switch"]');
    seam.value.run.mockImplementationOnce(async (command: MistCommand) => {
      seam.value.state = applyMistCommand(seam.value.state, command, ctx()).state;
      return { result: {} };
    });
    await click(controls[0]);
    expect(seam.value.run.mock.calls[0]).toHaveLength(1);
    expect(seam.value.run.mock.calls[0][0]).toEqual({
      type: 'settings.update',
      payload: { notifications: { qc: false } },
    });

    // undefined -> 0: recaptures 0 and sends { expectedRevision: 0 }
    seam.value = {
      ...seam.value,
      workspace: { ...seam.value.workspace, revision: 0 },
    };
    await act(async () => paint());
    await click(controls[1]);
    expect(seam.value.run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { notifications: { shipping: false } } },
      { expectedRevision: 0 },
    );
  });

  it('W163: exposes nav aria-label on VerticalSteps and validates workspaceName inline with required & maxLength=120', async () => {
    render();
    const nav = host.querySelector<HTMLElement>('nav.mist-vsteps');
    expect(nav?.getAttribute('aria-label')).toBe('设置分区');

    const fieldEl = host.querySelector<HTMLInputElement>('input[aria-label="公司显示名称"]')!;
    expect(fieldEl.required).toBe(true);
    expect(fieldEl.maxLength).toBe(120);

    // Blank value on blur shows inline error under the field only (no duplicate top FailureNotice) and does not submit
    const originalName = seam.value.state.settings.workspaceName;
    input('公司显示名称', '   ');
    await blur(fieldEl);
    expect(seam.value.run).not.toHaveBeenCalled();
    expect(fieldEl.getAttribute('aria-invalid')).toBe('true');
    const wrapper = fieldEl.closest('.mist-field')!;
    expect(wrapper.querySelector('[role="alert"]')?.textContent).toContain('公司显示名称须为1至120字');
    expect(host.textContent).not.toContain('设置未完成');

    // Over 120 chars also blocked inline without duplicate top FailureNotice
    input('公司显示名称', 'x'.repeat(121));
    await blur(fieldEl);
    expect(seam.value.run).not.toHaveBeenCalled();
    expect(wrapper.querySelector('[role="alert"]')?.textContent).toContain('公司显示名称须为1至120字');
    expect(host.textContent).not.toContain('设置未完成');

    // Reverting to original saved value clears inline error with no lingering top FailureNotice
    input('公司显示名称', originalName);
    expect(wrapper.querySelector('[role="alert"]')).toBeNull();
    expect(fieldEl.getAttribute('aria-invalid')).toBeNull();
    expect(host.textContent).not.toContain('设置未完成');
    expect(host.textContent).not.toContain('公司显示名称须为1至120字');
  });

  it('W172: preserves en-US translation for formatted settings activity templates while isolating raw actor/text from uiText', async () => {
    await ensureEnglishCatalogue();
    seam.value.state.events.push(
      {
        id: 'evt-costing',
        entityType: 'settings',
        entityId: 'settings',
        actor: '保存',
        at: '2026-12-20T01:00:00Z',
        text: '保存条目专业核算 ORD-001 / 12345678-1234-1234-1234-123456789abc（人工依据，成本待审批核实）',
        fileIds: [],
      },
      {
        id: 'evt-quote',
        entityType: 'settings',
        entityId: 'settings',
        actor: 'Alice',
        at: '2026-12-20T02:00:00Z',
        text: 'market.quotation.status',
        fileIds: [],
      },
      {
        id: 'evt-raw',
        entityType: 'settings',
        entityId: 'settings',
        actor: '取消',
        at: '2026-12-20T03:00:00Z',
        text: '保存',
        fileIds: [],
      },
    );
    await act(async () => {
      setInterfaceLanguage('en-US');
    });
    try {
      seam.nav = { route: { view: 'company-settings', section: 'activity' }, go: vi.fn() };
      render();
      const rows = [...host.querySelectorAll('.mist-tr')];
      expect(rows).toHaveLength(3);
      const cells = (row: Element) => [...row.querySelectorAll('[role="cell"]')].map(c => c.textContent);
      expect(cells(rows[0])[1]).toBe('保存');
      expect(cells(rows[0])[2]).toBe('Save line costing ORD-001');
      expect(cells(rows[1])[2]).toBe('Update quotation status');
      expect(cells(rows[2])[1]).toBe('取消');
      expect(cells(rows[2])[2]).toBe('保存');
    } finally {
      await act(async () => {
        setInterfaceLanguage('zh-CN');
      });
    }
  });
});
