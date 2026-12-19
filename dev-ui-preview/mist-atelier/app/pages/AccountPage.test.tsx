// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
const seam = vi.hoisted(() => ({
  section: 'profile',
  go: vi.fn(),
  run: vi.fn(),
  logout: vi.fn(),
  selectLocalProfile: vi.fn(),
  localMode: false,
  localProfiles: [] as Array<{ id: string; name: string; title?: string }>,
  signingIn: false,
  signingOut: false,
  logoutUnconfirmed: false,
  user: { id: 'sales', displayName: '沈禾', email: 'sales@example.test', department: '面料部' } as any,
}));
vi.mock('../runtime/auth', () => ({
  useMistSession: () => ({
    user: seam.user,
    logout: seam.logout,
    selectLocalProfile: seam.selectLocalProfile,
    localMode: seam.localMode,
    localProfiles: seam.localProfiles,
    signingIn: seam.signingIn,
    signingOut: seam.signingOut,
    logoutUnconfirmed: seam.logoutUnconfirmed,
  }),
}));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => ({ state: { settings: { profileName: '总经理', companyProfile: { legalName: '雾织贸易' } } }, run: seam.run }) }));
vi.mock('../runtime/organizationContext', () => ({ useOrganizationContext: () => ({ teams: [{ name: '面料一组' }], retry: vi.fn() }) }));
vi.mock('../nav', () => ({ useNav: () => ({ route: { section: seam.section }, go: seam.go }) }));
vi.mock('./AvatarStudio', () => ({ AvatarSettingRow: () => <button>编辑头像</button> }));
vi.mock('./ChangePassword', () => ({ ChangePasswordRow: () => <button>修改密码</button>, ChangeEmailRow: () => <button>修改邮箱</button>, LogoutAllRow: () => <button>退出所有设备</button> }));
import { AccountPage } from './AccountPage';
let root: Root, host: HTMLDivElement;
function paint() { root.render(<MistRoot><ToastProvider><AccountPage /></ToastProvider></MistRoot>); }
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  seam.section = 'profile';
  seam.localMode = false;
  seam.localProfiles = [];
  seam.signingIn = false;
  seam.signingOut = false;
  seam.logoutUnconfirmed = false;
  seam.user = { id: 'sales', displayName: '沈禾', email: 'sales@example.test', department: '面料部' };
  vi.clearAllMocks();
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); localStorage.clear(); });
it('shows the authenticated employee and organization without company-owner aliases or technical metadata', () => {
  act(paint);
  expect(getByRole(host, 'heading', { name: '我的账号' })).toBeTruthy();
  expect(host.textContent).toContain('沈禾'); expect(host.textContent).toContain('sales@example.test'); expect(host.textContent).toContain('面料一组');
  for (const absent of ['总经理', '分支', '代码版本', '提交时间', '数据类型', '公司内显示名']) expect(host.textContent).not.toContain(absent);
  expect(host.querySelector('[role="dialog"]')).toBeNull(); expect(seam.run).not.toHaveBeenCalled();
  const manual=getByRole(host,'link',{name:'使用手册'}) as HTMLAnchorElement;expect(new URL(manual.href).pathname).toBe('/manual/');expect(manual.target).toBe('_blank');expect(manual.rel).toContain('noopener');
});
it('keeps appearance settings local and navigates between page sections', () => {
  seam.section = 'appearance'; act(paint);
  const select = getByRole(host, 'combobox', { name: '界面语言' }) as HTMLSelectElement;
  expect([...select.options].map(option => option.value)).toEqual(['system', 'zh-CN', 'en-US']);
  act(() => { select.value = 'system'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(localStorage.getItem('bambook.device.locale')).toBe('"system"'); expect(seam.run).not.toHaveBeenCalled();
  // AccountPage subscribes to useInterfaceLanguage, so switching to system (en-US in jsdom) re-renders labels.
  act(() => getByRole(host, 'button', { name: /安全|Security/ }).click());
  expect(seam.go).toHaveBeenCalledWith('account', undefined, { section: 'security' });
  act(() => { select.value = 'zh-CN'; select.dispatchEvent(new Event('change', { bubbles: true })); });
});
it('keeps logout available on the security page', () => {
  seam.section = 'security'; seam.logout.mockResolvedValue(undefined); act(paint);
  act(() => getByRole(host, 'button', { name: '退出登录' }).click());
  expect(seam.logout).toHaveBeenCalledOnce();
});
it('changes theme and table density without updating the company', () => {
  seam.section = 'appearance'; act(paint);
  act(() => getByRole(host, 'radio', { name: '深色', exact: true }).click());
  expect(localStorage.getItem('bambook.device.theme')).toBe('"dark"');
  const density = getByRole(host, 'combobox', { name: '列表密度' }) as HTMLSelectElement;
  act(() => { density.value = 'compact'; density.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(localStorage.getItem('bambook.device.density')).toBe('"compact"'); expect(seam.run).not.toHaveBeenCalled();
});
it('offers device-only notification and operation sound controls',()=>{
  seam.section='appearance';act(paint);
  const notifications=getByRole(host,'switch',{name:'通知提示音'});
  const operations=getByRole(host,'switch',{name:'操作反馈音'});
  // Notification sound is off until the user turns it on.
  expect((notifications as HTMLInputElement).checked).toBe(false);
  expect((operations as HTMLInputElement).checked).toBe(true);
  expect(queryByRole(host,'button',{name:'试听通知'})).toBeNull();
  expect(queryByRole(host,'button',{name:'试听完成'})).toBeNull();
  expect(queryByRole(host,'button',{name:'试听失败'})).toBeNull();
  expect(queryByRole(host,'combobox',{name:'声音风格'})).toBeNull();
  expect(getByRole(host,'slider',{name:'提示音量'})).toBeTruthy();
  act(()=>notifications.click());
  expect(JSON.parse(localStorage.getItem('bambook.ui-sound.v1')!).notifications).toBe(true);
  expect(seam.run).not.toHaveBeenCalled();
});

it('shows a bad toast on real logout failure while leaving logoutUnconfirmed handling intact', async () => {
  seam.section = 'security';
  seam.logout.mockRejectedValueOnce(new Error('退出服务异常'));
  act(paint);
  await act(async () => getByRole(host, 'button', { name: '退出登录' }).click());
  expect(document.body.textContent).toContain('退出服务异常');

  seam.logout.mockRejectedValueOnce(new Error('服务器退出未确认，请重试。'));
  await act(async () => getByRole(host, 'button', { name: '退出登录' }).click());
  expect(document.body.textContent).not.toContain('服务器退出未确认，请重试。');
});

it('guards local profile switching with a synchronous lock and formats company-level department head labels', async () => {
  seam.user = { id: 'gm', displayName: '沈禾', email: 'gm@example.test', company: { name: '雾织贸易' }, department: '', isDepartmentHead: true };
  seam.localMode = true;
  seam.localProfiles = [{ id: 'gm', name: '沈禾' }, { id: 'ops', name: '陆行' }];
  let resolveSwitch!: () => void;
  seam.selectLocalProfile.mockReturnValue(new Promise<void>(r => { resolveSwitch = r; }));
  act(paint);
  expect(host.textContent).toContain('公司顶层');
  expect(host.textContent).toContain('（部门主管）');
  const targetBtn = getByRole(host, 'button', { name: '陆行' });
  await act(async () => { targetBtn.click(); targetBtn.click(); });
  expect(seam.selectLocalProfile).toHaveBeenCalledTimes(1);
  await act(async () => resolveSwitch());
});
