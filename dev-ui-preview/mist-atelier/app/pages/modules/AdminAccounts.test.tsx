// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../../components/mist/pageNavigation';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { bindBusinessClock } from '../../runtime/businessClock';
import * as authMod from '../../runtime/auth';
import { AdminAccounts, AdminAuditLog, AdminRoles } from './AdminAccounts';

const api = vi.hoisted(() => ({
  listAccounts: vi.fn(), listRoles: vi.fn(), listPermissions: vi.fn(), teams: vi.fn(), createAccount: vi.fn(), updateAccount: vi.fn(), setRoles: vi.fn(), saveAccountAssignment: vi.fn(), updateDepartment: vi.fn(), createRole: vi.fn(), updateRole: vi.fn(), deleteRole: vi.fn(), updateRolePermissions: vi.fn(), disable: vi.fn(), reject: vi.fn(), resetPassword: vi.fn(), auditLogs: vi.fn(), exportAuditLogs: vi.fn(),
}));
vi.mock('../../runtime/organization', async orig => ({ ...(await orig<typeof import('../../runtime/organization')>()), organizationApi: api }));
const mockCtx = vi.hoisted(() => ({
  workspace: { workspace: null as any, state: null as any, changeMember: undefined as any, run: undefined as any },
  companyId: 'c1' as string | undefined,
  toasts: [] as Array<[string, string | undefined]>,
}));
vi.mock('../../../../../components/mist', async orig => {
  const mod = await orig<typeof import('../../../../../components/mist')>();
  return {
    ...mod,
    useToast: () => {
      const real = mod.useToast();
      return (text: string, tone?: 'ok' | 'bad') => {
        mockCtx.toasts.push([text, tone]);
        real(text, tone);
      };
    },
  };
});
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => mockCtx.workspace }));
vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({ sessionKey: 'a', user: { id: 'owner', companyId: mockCtx.companyId }, hasRole: () => true, hasPermission: () => true });
  return { useMistSession, useOptionalMistSession: useMistSession };
});
const nav = vi.hoisted(() => ({ route: { view: 'admin-panel' } as any, go: vi.fn() }));
vi.mock('../../nav', () => ({ useNav: () => ({ route: nav.route, go: nav.go }) }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement, root: Root;
const button = (text: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === text)!;
const field = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
function type(element: HTMLInputElement, value: string) {
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); });
}
function choose(label: string, value: string) {
  const select = document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
  act(() => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); });
}
beforeEach(async () => {
  api.listAccounts.mockResolvedValue({ users: [], departments: [{ id: 'company', name: '公司', parentId: null }, { id: 'd1', name: '业务部', parentId: 'company' }] });
  api.listRoles.mockResolvedValue({ roles: [{ id: 'role-sales@c1', name: '业务员', permissions: [], isSystem: true }] });
  api.listPermissions.mockResolvedValue({ permissions: [{ id: 'p1', scope: 'orders:read', description: null }] });
  api.teams.mockResolvedValue({ teams: [] });
  api.createAccount.mockReset();
  api.updateAccount.mockReset().mockResolvedValue({});
  api.setRoles.mockReset().mockResolvedValue({});
  api.saveAccountAssignment.mockReset().mockResolvedValue({});
  api.updateDepartment.mockReset().mockResolvedValue({});
  api.createRole.mockReset().mockResolvedValue({ role: { id: 'role-custom', name: '跟单', description: '', isSystem: false, permissions: ['orders:read'] } });
  api.updateRole.mockReset().mockResolvedValue({ ok: true });
  api.deleteRole.mockReset().mockResolvedValue({ ok: true });
  api.updateRolePermissions.mockReset().mockResolvedValue({ ok: true });
  api.disable.mockReset().mockResolvedValue({ ok: true });
  api.reject.mockReset().mockResolvedValue({ ok: true });
  api.resetPassword.mockReset().mockResolvedValue({ temporaryPassword: 'TempPassword1!' });
  api.auditLogs.mockReset();
  api.exportAuditLogs.mockReset();
  bindBusinessClock(undefined);
  mockCtx.workspace = { workspace: null, state: null, changeMember: undefined, run: undefined };
  mockCtx.companyId = 'c1';
  mockCtx.toasts = [];
  setInterfaceLanguage('zh-CN');
  nav.route = { view: 'admin-panel' };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

async function openCreate() {
  await act(async () => button('新建账号').click());
  type(field('姓名'), '新员工'); type(field('登录邮箱'), 'new@example.com');
  choose('任职部门', 'd1'); choose('岗位', 'role-sales@c1');
}

it('lets the drawer footer lay out all four available account actions independently', async () => {
  act(() => root.unmount());
  api.listAccounts.mockResolvedValueOnce({
    users: [{ id: 'staff-one', displayName: '模拟同事', email: 'team@example.test', status: 'active', roleIds: ['role-sales@c1'] }],
    departments: [],
  });
  root = createRoot(host);
  await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));
  const row = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(element => element.textContent?.includes('模拟同事'));
  expect(row).toBeDefined();
  await act(async () => row!.click());
  const footer = document.querySelector('.mist-drawer-foot');
  expect([...footer!.children].map(action => [action.tagName, action.textContent?.trim()])).toEqual([
    ['BUTTON', '修改资料与岗位'], ['BUTTON', '重置密码'], ['BUTTON', '停用账号'], ['BUTTON', '员工档案'],
  ]);
});

it('creates an account by invitation without an initial password and reports the real delivery result', async () => {
  api.createAccount.mockResolvedValueOnce({ userId: 'u1', reactivated: false, invitation: { status: 'unavailable', message: '账号已保留，邮件服务未配置，请联系平台管理员后重发。' } });
  await openCreate();
  choose('账号开通方式', 'invite');
  expect(field('初始密码')).toBeNull();
  await act(async () => button('创建账号').click());
  expect(api.createAccount).toHaveBeenCalledWith(expect.objectContaining({ deliveryMode: 'invite', email: 'new@example.com' }));
  expect(api.createAccount.mock.calls[0][0]).not.toHaveProperty('password');
  expect(document.body.textContent).toContain('邀请邮件未发出');
  expect(document.body.textContent).toContain('邮件服务未配置');
  expect(document.body.textContent).not.toContain('邀请邮件已提交发送');
});

it('keeps the initial-password mode and tells the admin the employee must change it at first login', async () => {
  api.createAccount.mockResolvedValueOnce({ userId: 'u1', reactivated: false });
  await openCreate();
  type(field('初始密码'), 'safe-pass-1');
  await act(async () => button('创建账号').click());
  expect(api.createAccount).toHaveBeenCalledWith(expect.objectContaining({ deliveryMode: 'password', password: 'safe-pass-1' }));
  expect(document.body.textContent).toContain('首次登录');
});

it('sends a new company without departments to department setup instead of an empty required choice', async () => {
  act(() => root.unmount());
  api.listAccounts.mockResolvedValueOnce({ users: [], departments: [{ id: 'company', name: '公司', parentId: null }] });
  root = createRoot(host);
  await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));
  await act(async () => button('新建账号').click());
  expect(document.querySelector('select[aria-label="任职部门"]')).toBeNull();
  expect(document.body.textContent).toContain('还没有可任职的部门');
  await act(async () => button('去建立部门').click());
  expect(nav.go).toHaveBeenCalledWith('hr', undefined, { section: 'org' });
});

const auditRow = { id: 'audit-one', targetType: 'Department', targetId: 'department-one',
  action: 'edit_department', actorId: 'owner', createdAt: '2026-11-15T04:00:00Z' };
async function showAuditLog() {
  await act(async () => root.render(<MistRoot><ToastProvider><AdminAuditLog /></ToastProvider></MistRoot>));
}

it('shows unread audits as unavailable and retries the same query before presenting a real empty result', async () => {
  api.auditLogs.mockRejectedValueOnce(new Error('暂时无法读取')).mockResolvedValueOnce({ logs: [], total: 0 });
  await showAuditLog();
  expect(host.textContent).toContain('审计日志读取失败');
  expect(host.textContent).not.toContain('没有审计记录');
  expect(host.textContent).not.toMatch(/共\s*0\s*条/);
  await act(async () => button('重试').click());
  expect(api.auditLogs).toHaveBeenLastCalledWith({ limit: 50, offset: 0, targetType: '' }, expect.any(AbortSignal));
  expect(host.textContent).toContain('没有审计记录');
  expect(host.textContent).toMatch(/共\s*0\s*条/);
});

it('withholds counts and old rows after a filter fails, then restores that filter on retry', async () => {
  api.auditLogs.mockResolvedValueOnce({ logs: [auditRow], total: 8 })
    .mockRejectedValueOnce(new Error('筛选请求失败')).mockResolvedValueOnce({ logs: [auditRow], total: 1 });
  await showAuditLog();
  expect(host.textContent).toContain('department-one');
  await act(async () => choose('审计对象', 'Department'));
  expect(host.textContent).not.toContain('department-one');
  expect(host.textContent).not.toMatch(/共\s*8\s*条/);
  await act(async () => button('重试').click());
  expect(api.auditLogs).toHaveBeenLastCalledWith({ limit: 50, offset: 0, targetType: 'Department' }, expect.any(AbortSignal));
  expect(host.textContent).toContain('department-one');
  expect(host.textContent).toMatch(/共\s*1\s*条/);
});

it('identifies an export failure without labelling valid audit rows as unread', async () => {
  api.auditLogs.mockResolvedValue({ logs: [auditRow], total: 1 });
  api.exportAuditLogs.mockRejectedValueOnce(new Error('无法生成文件'));
  await showAuditLog();
  await act(async () => button('导出 CSV').click());
  expect(host.textContent).toContain('审计日志导出未完成');
  expect(host.textContent).not.toContain('审计日志读取失败');
  expect(host.textContent).toContain('department-one');
});

it('releases old department headship when transferring a head to another department or company top-level', async () => {
  act(() => root.unmount());
  const departments = [
    { id: 'company', name: '公司', parentId: null, updatedAt: '2026-11-15T00:00:00Z' },
    { id: 'd1', name: '面料部', parentId: 'company', headId: 'head-u1', updatedAt: '2026-11-15T00:00:00Z' },
    { id: 'd2', name: '成衣部', parentId: 'company', headId: null, updatedAt: '2026-11-15T00:00:00Z' },
  ];
  api.listAccounts.mockResolvedValue({
    users: [{ id: 'head-u1', displayName: '张主管', email: 'head@example.test', status: 'active', departmentId: 'd1', department: '面料部', roleIds: ['role-sales@c1'] }],
    departments,
  });
  api.listRoles.mockResolvedValue({
    roles: [
      { id: 'role-sales@c1', name: '业务员', permissions: [], isSystem: true },
      { id: 'role-finance@c1', name: '财务', permissions: [], isSystem: true },
    ],
  });
  root = createRoot(host);
  await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));
  const row = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(el => el.textContent?.includes('张主管'))!;
  await act(async () => row.click());
  await act(async () => button('修改资料与岗位').click());
  choose('任职部门', 'd2');
  await act(async () => button('保存').click());
  expect(api.updateDepartment).toHaveBeenCalledWith('d1', {
    headId: null,
    expectedHeadId: 'head-u1',
    expectedUpdatedAt: '2026-11-15T00:00:00Z',
  });
});

it('auto-opens the create account drawer when routed with id=new or section=accounts-new', async () => {
  act(() => root.unmount());
  nav.route = { view: 'company-settings', id: 'new', section: 'accounts' };
  root = createRoot(host);
  await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));
  expect(document.body.textContent).toContain('创建账号');
  expect(field('登录邮箱')).toBeTruthy();
});

it('exposes admin.create-account anchor and danger disable button/confirmation', async () => {
  act(() => root.unmount());
  api.listAccounts.mockResolvedValue({
    users: [{ id: 'staff-w11', displayName: '张主管', email: 'head@example.test', status: 'active', departmentId: 'd1', department: '面料部', roleIds: ['role-sales@c1'] }],
    departments: [{ id: 'root', name: '模拟公司', parentId: null }, { id: 'd1', name: '面料部', parentId: 'root' }],
  });
  root = createRoot(host);
  await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));
  expect(host.querySelector('[data-ai-guide="admin.create-account"]')).toBeTruthy();
  const row = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(el => el.textContent?.includes('张主管'))!;
  await act(async () => row.click());
  const disableBtn = button('停用账号');
  expect(disableBtn.getAttribute('data-variant')).toBe('danger');
  await act(async () => disableBtn.click());
  const confirmBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.trim() === '确认')!;
  expect(confirmBtn.getAttribute('data-variant')).toBe('danger');
});

it('renders Chinese audit action and Company target labels in AdminAuditLog', async () => {
  const rows = [
    { id: 'a1', targetType: 'UserAccount', targetId: 'u1', action: 'enable_company_account', actorId: 'owner', createdAt: '2026-11-15T04:00:00Z' },
    { id: 'a2', targetType: 'UserAccount', targetId: 'u2', action: 'disable_company_account', actorId: 'owner', createdAt: '2026-11-15T04:01:00Z' },
    { id: 'a3', targetType: 'UserAccount', targetId: 'u3', action: 'update_account_assignment', actorId: 'owner', createdAt: '2026-11-15T04:02:00Z' },
    { id: 'a4', targetType: 'UserAccount', targetId: 'u4', action: 'appoint_initial_general_manager', actorId: 'owner', createdAt: '2026-11-15T04:03:00Z' },
    { id: 'a5', targetType: 'Company', targetId: 'c1', action: 'platform_company_enter', actorId: 'platform-1', createdAt: '2026-11-15T04:04:00Z' },
    { id: 'a6', targetType: 'Company', targetId: 'c1', action: 'platform_company_exit', actorId: 'platform-1', createdAt: '2026-11-15T04:05:00Z' },
    { id: 'a7', targetType: 'Company', targetId: 'c1', action: 'platform.company.settings.update', actorId: 'platform-1', createdAt: '2026-11-15T04:06:00Z' },
  ];
  api.auditLogs.mockResolvedValueOnce({ logs: rows, total: rows.length });
  await showAuditLog();
  for (const label of ['启用公司账号', '停用公司账号', '调整账号归属', '指定首位总经理', '进入公司后台', '退出公司后台', '调整公司设置']) {
    expect(host.textContent).toContain(label);
  }
  for (const raw of ['enable_company_account', 'disable_company_account', 'update_account_assignment', 'appoint_initial_general_manager', 'platform_company_enter', 'platform_company_exit', 'platform.company.settings.update']) {
    expect(host.textContent).not.toContain(raw);
  }
  const targetSelect = host.querySelector<HTMLSelectElement>('select[aria-label="审计对象"]')!;
  expect([...targetSelect.options].some(option => option.value === 'Company' && option.textContent === '公司')).toBe(true);
  expect(host.textContent).toContain('公司 c1');
});

it('W27: blocks blank displayName or email when editing an identity-editable account, and still allows saving read-only-identity accounts', async () => {
  act(() => root.unmount());
  api.listAccounts.mockResolvedValue({
    users: [
      { id: 'u-edit', displayName: '林晓', email: 'lin@example.test', status: 'active', departmentId: 'd1', department: '业务部', roleIds: ['role-sales@c1'], identityEditable: true },
      { id: 'u-locked', displayName: '外联号', email: 'ext@example.test', status: 'active', departmentId: 'd1', department: '业务部', roleIds: ['role-sales@c1'], identityEditable: false },
    ],
    departments: [{ id: 'company', name: '公司', parentId: null }, { id: 'd1', name: '业务部', parentId: 'company' }],
  });
  root = createRoot(host);
  await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));

  // 1) 编辑可改身份账号：空白姓名拦截
  const editRow = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(el => el.textContent?.includes('林晓'))!;
  await act(async () => editRow.click());
  await act(async () => button('修改资料与岗位').click());
  type(field('姓名'), '   ');
  await act(async () => button('保存').click());
  expect(document.body.textContent).toContain('请填写姓名');
  expect(api.saveAccountAssignment).not.toHaveBeenCalled();

  // 2) 恢复姓名、清空登录邮箱拦截
  type(field('姓名'), ' 林晓新 ');
  type(field('登录邮箱'), '   ');
  await act(async () => button('保存').click());
  expect(document.body.textContent).toContain('请填写登录邮箱');
  expect(api.saveAccountAssignment).not.toHaveBeenCalled();

  // 3) 补齐合法邮箱后正常保存 trim 后的值
  type(field('登录邮箱'), ' lin.new@example.test ');
  await act(async () => button('保存').click());
  expect(api.saveAccountAssignment).toHaveBeenCalledWith('u-edit', {
    displayName: '林晓新',
    email: 'lin.new@example.test',
    departmentId: 'd1',
    roles: ['role-sales@c1'],
  });

  // 4) 不可改身份账号（identityEditable: false）不误拦保存
  api.saveAccountAssignment.mockClear();
  const lockedRow = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(el => el.textContent?.includes('外联号'))!;
  await act(async () => lockedRow.click());
  await act(async () => button('修改资料与岗位').click());
  await act(async () => button('保存').click());
  expect(api.saveAccountAssignment).toHaveBeenCalledWith('u-locked', expect.objectContaining({
    departmentId: 'd1',
    roles: ['role-sales@c1'],
  }));
});

it('W30 P2-3b: guards AdminAccounts create/edit drawer with useUnsavedGuard (clean, revert, dirty cancel/Esc/scrim/nav/beforeunload, failure restore, success release)', async () => {
  act(() => root.unmount());
  let attemptNav: ((fn: () => void) => void) | undefined;
  function Guarded({ children }: { children: React.ReactNode }) {
    const controller = usePageNavigationController();
    attemptNav = controller.attempt;
    return <PageNavigationGuardContext.Provider value={controller.register}><MistRoot><ToastProvider>{children}</ToastProvider></MistRoot></PageNavigationGuardContext.Provider>;
  }
  api.listAccounts.mockResolvedValue({
    users: [{ id: 'u1', displayName: '林晓', email: 'lin@example.test', status: 'active', departmentId: 'd1', department: '业务部', roleIds: ['role-sales@c1'], identityEditable: true }],
    departments: [{ id: 'company', name: '公司', parentId: null }, { id: 'd1', name: '业务部', parentId: 'company' }],
  });
  api.teams.mockResolvedValue({
    teams: [
      { id: 't1', name: '一组', departmentId: 'd1', department: '业务部', status: 'active', memberCount: 1, members: [{ id: 'm1', userId: 'u1', role: 'member', leftAt: null }] },
      { id: 't2', name: '二组', departmentId: 'd1', department: '业务部', status: 'active', memberCount: 0, members: [] },
    ],
  });
  root = createRoot(host);
  await act(async () => root.render(<Guarded><AdminAccounts /></Guarded>));

  // 1. 新建账号干净态直接关闭：零误弹
  await act(async () => button('新建账号').click());
  expect(getByRole(document.body, 'dialog', { name: '新建账号' })).toBeTruthy();
  await act(async () => button('取消').click());
  expect(queryByRole(document.body, 'dialog', { name: '新建账号' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // 2. 编辑账号改后还原（含勾选/反选小组复选框）：零误弹
  const row = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(el => el.textContent?.includes('林晓'))!;
  await act(async () => row.click());
  await act(async () => button('修改资料与岗位').click());
  type(field('姓名'), '林晓临时');
  type(field('姓名'), '林晓');
  const team2Box = [...document.querySelectorAll('label.mist-check')].find(l => l.textContent?.includes('二组'))!.querySelector('input')!;
  await act(async () => team2Box.click());
  await act(async () => team2Box.click());
  await act(async () => button('取消').click());
  expect(queryByRole(document.body, 'dialog', { name: '修改资料与岗位' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // 3. 脏态拦截取消、Esc、遮罩、站内导航与 beforeunload
  await act(async () => button('修改资料与岗位').click());
  type(field('姓名'), '林晓已改');

  const unloadEvt = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unloadEvt);
  expect(unloadEvt.defaultPrevented).toBe(true);

  await act(async () => button('取消').click());
  const cancelGuard = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => getByRole(cancelGuard, 'button', { name: '继续编辑' }).click());
  expect(getByRole(document.body, 'dialog', { name: '修改资料与岗位' })).toBeTruthy();

  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  const escGuard = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => getByRole(escGuard, 'button', { name: '继续编辑' }).click());

  const scrim = document.querySelector('.mist-scrim') as HTMLElement;
  await act(async () => scrim.click());
  const scrimGuard = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => getByRole(scrimGuard, 'button', { name: '继续编辑' }).click());

  const navDone = vi.fn();
  await act(async () => attemptNav?.(navDone));
  expect(navDone).not.toHaveBeenCalled();
  const navGuard = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => getByRole(navGuard, 'button', { name: '继续编辑' }).click());

  // 4. 保存失败 restore() 后仍受守卫保护
  api.saveAccountAssignment.mockRejectedValueOnce(new Error('账号写入超时'));
  await act(async () => button('保存').click());
  expect(document.body.textContent).toContain('账号写入超时');
  await act(async () => button('取消').click());
  const failGuard = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => getByRole(failGuard, 'button', { name: '继续编辑' }).click());

  // 5. 保存成功 release() 正常关闭零误弹
  api.saveAccountAssignment.mockResolvedValueOnce({});
  await act(async () => button('保存').click());
  expect(queryByRole(document.body, 'dialog', { name: '修改资料与岗位' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
});

it('W30 P2-3b: guards AdminRoles create-role drawer across clean exit, dirty block, failure restore, and success release', async () => {
  act(() => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(<MistRoot><ToastProvider><AdminRoles /></ToastProvider></MistRoot>));

  // 干净态直接关闭
  await act(async () => button('新建岗位').click());
  await act(async () => button('取消').click());
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // 脏态拦截取消，保存失败 restore 后继续拦截，成功后 release 关闭
  await act(async () => button('新建岗位').click());
  type(field('岗位名称'), '单证专员');
  choose('参照岗位', 'role-sales@c1');
  const readBtn = [...(document.querySelector('[role="group"][aria-label="订单权限"]')?.querySelectorAll('button') ?? [])].find(b => b.textContent?.trim() === '查看') as HTMLButtonElement;
  await act(async () => readBtn.click());
  await act(async () => button('取消').click());
  const guard = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => getByRole(guard, 'button', { name: '继续编辑' }).click());

  api.createRole.mockRejectedValueOnce(new Error('岗位名称重复'));
  await act(async () => [...document.querySelectorAll('button')].find(b => b.textContent?.startsWith('创建岗位'))!.click());
  expect(document.body.textContent).toContain('岗位名称重复');
  await act(async () => button('取消').click());
  const afterFail = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => getByRole(afterFail, 'button', { name: '继续编辑' }).click());

  api.createRole.mockResolvedValueOnce({ role: { id: 'role-c2', name: '单证专员', description: '', isSystem: false, permissions: ['orders:read'] } });
  await act(async () => [...document.querySelectorAll('button')].find(b => b.textContent?.startsWith('创建岗位'))!.click());
  expect(queryByRole(document.body, 'dialog', { name: '新建岗位' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
});

it('W32 W31-NEW-3: translates Organization column/drawer labels and widens the search input container in en-US', async () => {
  await ensureEnglishCatalogue();
  act(() => setInterfaceLanguage('en-US'));
  try {
    act(() => root.unmount());
    api.listAccounts.mockResolvedValueOnce({
      users: [{ id: 'staff-en', displayName: 'Alex Lin', email: 'alex@example.test', status: 'active', department: 'Merchandising', roleIds: ['role-sales@c1'] }],
      departments: [{ id: 'company', name: 'Company', parentId: null }, { id: 'd1', name: 'Merchandising', parentId: 'company' }],
    });
    root = createRoot(host);
    await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));

    const headers = [...host.querySelectorAll('[role="columnheader"]')].map(el => el.textContent?.trim() ?? '');
    expect(headers).toContain('Organization');
    expect(headers.join(' ')).not.toContain('组织归属');

    const searchInput = host.querySelector<HTMLInputElement>('input[placeholder="Name, email, or department"]');
    expect(searchInput).not.toBeNull();
    const fieldWrap = searchInput?.closest('.mist-field')?.parentElement as HTMLElement | null;
    expect(fieldWrap?.style.minWidth).toBe('min(260px, 100%)');
    expect(fieldWrap?.style.maxWidth).toBe('100%');

    const row = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(el => el.textContent?.includes('Alex Lin'));
    await act(async () => row!.click());
    const drawerLabels = [...document.querySelectorAll('.mist-kv dt')].map(el => el.textContent?.trim() ?? '');
    expect(drawerLabels).toContain('Organization');
    expect(drawerLabels).not.toContain('组织归属');
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
  }
});

it('W46 Track A: clears previous department headId when changing an active department head to a company-level role without changing departmentId', async () => {
  act(() => root.unmount());
  const departments = [
    { id: 'company', name: '公司', parentId: null, updatedAt: '2026-11-15T00:00:00Z' },
    { id: 'd1', name: '面料部', parentId: 'company', headId: 'head-u1', updatedAt: '2026-11-15T00:00:00Z' },
  ];
  api.listAccounts.mockResolvedValue({
    users: [{ id: 'head-u1', displayName: '张主管', email: 'head@example.test', status: 'active', departmentId: 'd1', department: '面料部', roleIds: ['role-sales@c1'] }],
    departments,
  });
  api.listRoles.mockResolvedValue({
    roles: [
      { id: 'role-sales@c1', name: '业务员', permissions: [], isSystem: true },
      { id: 'role-super-admin@c1', name: '总经理', permissions: [], isSystem: true },
      { id: 'role-finance@c1', name: '财务', permissions: [], isSystem: true },
    ],
  });
  root = createRoot(host);
  await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));
  const row = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(el => el.textContent?.includes('张主管'))!;
  await act(async () => row.click());
  await act(async () => button('修改资料与岗位').click());

  // 仅将岗位改为公司级（总经理），未改任职部门 d1
  choose('岗位', 'role-super-admin@c1');
  await act(async () => button('保存').click());

  expect(api.saveAccountAssignment).toHaveBeenCalledWith('head-u1', expect.objectContaining({
    departmentId: 'd1',
    roles: ['role-super-admin@c1'],
  }));
  expect(api.updateDepartment).toHaveBeenCalledTimes(1);
  expect(api.updateDepartment).toHaveBeenCalledWith('d1', {
    headId: null,
    expectedHeadId: 'head-u1',
    expectedUpdatedAt: '2026-11-15T00:00:00Z',
  });
});

it('W61-Fix-B P0-3: surfaces a warning banner in AdminAuditLog when loading operator names fails', async () => {
  act(() => root.unmount());
  const { AdminAuditLog } = await import('./AdminAccounts');
  api.listAccounts.mockRejectedValue(new Error('名单服务暂不可用'));
  api.auditLogs = vi.fn().mockResolvedValue({
    logs: [{ id: 'log-1', actorId: 'uuid-actor-1', action: 'create_user', targetType: 'UserAccount', targetId: 'uuid-target-1', createdAt: '2026-12-10T01:00:00Z' }],
    total: 1,
  });
  root = createRoot(host);
  await act(async () => root.render(<MistRoot><ToastProvider><AdminAuditLog /></ToastProvider></MistRoot>));
  expect(host.textContent).toContain('操作人名单读取失败，暂显示编号');
  expect(host.textContent).toContain('uuid-actor-1');
});

it('W82-Fix-B: uses own-property lookup for AUDIT_ACTIONS and AUDIT_TARGETS', async () => {
  act(() => root.unmount());
  const { AdminAuditLog } = await import('./AdminAccounts');
  api.listAccounts.mockResolvedValue({ users: [], departments: [] });
  api.auditLogs = vi.fn().mockResolvedValue({
    logs: [{ id: 'log-proto', actorId: 'uuid-actor-1', action: 'toString', targetType: 'constructor', targetId: 't-1', createdAt: '2026-12-10T01:00:00Z' }],
    total: 1,
  });
  root = createRoot(host);
  await act(async () => root.render(<MistRoot><ToastProvider><AdminAuditLog /></ToastProvider></MistRoot>));
  expect(host.textContent).toContain('toString');
  expect(host.textContent).toContain('constructor');
  expect(host.textContent).not.toContain('function toString');
  expect(host.textContent).not.toContain('function Object');
});

it('W107: paginates AdminAccounts with full-list sort, resets on filter change, preserves page on drawer open, and clamps 22->20->21 to 1/2', async () => {
  act(() => root.unmount());
  const makeUser = (i: number, status: 'active' | 'disabled', name?: string) => ({
    id: `u-${String(i).padStart(3, '0')}`,
    displayName: name ?? `员工-${String(i).padStart(3, '0')}`,
    email: `u${i}@example.test`,
    status,
    departmentId: 'd1',
    department: '业务部',
    roleIds: ['role-sales@c1'],
    lastLoginAt: null,
  });
  const users42 = [
    ...Array.from({ length: 22 }, (_, i) => makeUser(i + 1, 'active', i === 21 ? 'ZZZ-末位' : undefined)),
    ...Array.from({ length: 20 }, (_, i) => makeUser(i + 23, 'disabled')),
  ];
  api.listAccounts.mockResolvedValueOnce({
    users: users42,
    departments: [{ id: 'company', name: '公司', parentId: null }, { id: 'd1', name: '业务部', parentId: 'company' }],
  });
  root = createRoot(host);
  await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));
  const table = () => getByRole(host, 'table', { name: '公司账号' });
  const rowsOf = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('[role="row"]')].slice(1);
  expect(rowsOf(table())).toHaveLength(20);
  expect(table().textContent).toContain('1 / 3');

  // Go to 3/3 (2 rows)
  await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
  await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
  expect(rowsOf(table())).toHaveLength(2);
  expect(table().textContent).toContain('3 / 3');

  // Filter status=active (42 -> 22): resets to 1/2
  choose('账号状态', 'active');
  expect(rowsOf(table())).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');
  expect(table().textContent).not.toContain('ZZZ-末位');

  // Go to 2/2 and click sort header -> sorts FULL list (ZZZ-末位 moves to page 1!) and resets to 1/2
  await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
  expect(table().textContent).toContain('2 / 2');
  expect(table().textContent).toContain('ZZZ-末位');
  const nameHeader = getByRole(table(), 'columnheader', { name: /姓名/ });
  await act(async () => nameHeader.click()); // asc
  await act(async () => nameHeader.click()); // desc
  expect(table().textContent).toContain('1 / 2');
  expect(rowsOf(table())[0].textContent).toContain('ZZZ-末位');

  // Go to 2/2, click row to open detail drawer -> stays on 2/2
  await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
  expect(table().textContent).toContain('2 / 2');
  await act(async () => rowsOf(table())[0].click());
  expect(table().textContent).toContain('2 / 2');

  // Trigger reload via saveAccountAssignment: 22 active -> 20 active (clamps to 1, hides pagination)
  api.listAccounts.mockResolvedValueOnce({
    users: [...users42.slice(0, 20), ...users42.slice(22)],
    departments: [{ id: 'company', name: '公司', parentId: null }, { id: 'd1', name: '业务部', parentId: 'company' }],
  });
  await act(async () => button('修改资料与岗位').click());
  await act(async () => button('保存').click());
  expect(queryByRole(table(), 'button', { name: '下一页' })).toBeNull();
  expect(rowsOf(table())).toHaveLength(20);

  // Trigger reload via saveAccountAssignment: 20 active -> 21 active (stays on 1/2, 20 rows)
  api.listAccounts.mockResolvedValueOnce({
    users: [...users42.slice(0, 21), ...users42.slice(22)],
    departments: [{ id: 'company', name: '公司', parentId: null }, { id: 'd1', name: '业务部', parentId: 'company' }],
  });
  await act(async () => button('修改资料与岗位').click());
  await act(async () => button('保存').click());
  expect(rowsOf(table())).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');
});

it('W107: paginates AdminRoles at 20 rows, preserves full count in toolbar, and clamps 25->20->21 to 1/2', async () => {
  act(() => root.unmount());
  const roles25 = Array.from({ length: 25 }, (_, i) => ({
    id: `role-c-${String(i + 1).padStart(2, '0')}`,
    name: `岗位-${String(i + 1).padStart(2, '0')}`,
    permissions: ['orders:read'],
    isSystem: false,
  }));
  api.listAccounts.mockResolvedValue({ users: [], departments: [] });
  api.listRoles.mockResolvedValueOnce({ roles: roles25 });
  root = createRoot(host);
  await act(async () => root.render(<MistRoot><ToastProvider><AdminRoles /></ToastProvider></MistRoot>));
  const table = () => getByRole(host, 'table', { name: '岗位' });
  const rowsOf = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('[role="row"]')].slice(1);
  expect(rowsOf(table())).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');
  expect(host.textContent).toContain('共 25 个岗位');

  await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
  expect(rowsOf(table())).toHaveLength(5);
  expect(table().textContent).toContain('2 / 2');

  // Create/reload with 20 roles -> clamps to 1, hides pagination
  api.listRoles.mockResolvedValueOnce({ roles: roles25.slice(0, 20) });
  await act(async () => button('新建岗位').click());
  type(field('岗位名称'), '临时岗位');
  choose('参照岗位', 'role-c-01');
  await act(async () => [...document.querySelectorAll('button')].find(b => b.textContent?.includes('创建岗位'))!.click());
  expect(queryByRole(table(), 'button', { name: '下一页' })).toBeNull();
  expect(rowsOf(table())).toHaveLength(20);

  // Reload with 21 roles -> stays on 1/2 (20 rows)
  api.listRoles.mockResolvedValueOnce({ roles: roles25.slice(0, 21) });
  await act(async () => button('新建岗位').click());
  type(field('岗位名称'), '临时岗位2');
  choose('参照岗位', 'role-c-01');
  await act(async () => [...document.querySelectorAll('button')].find(b => b.textContent?.includes('创建岗位'))!.click());
  expect(rowsOf(table())).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');
});

it('W120: renders ACCOUNT_STATUS pills in en-US and uses locale-aware colon separators for grant and department headship failure toasts', async () => {
  try {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
    act(() => root.unmount());
    mockCtx.companyId = undefined;
    mockCtx.workspace = {
      workspace: { id: 'w-en', name: 'Demo Co', ownerId: 'owner', access: { canManageMembers: true } },
      state: { members: [], memberGroups: [] },
      changeMember: vi.fn().mockRejectedValue(new Error('grant failed')),
      run: undefined,
    };
    const departments = [
      { id: 'company', name: 'HQ', parentId: null, updatedAt: '2026-11-15T00:00:00Z' },
      { id: 'd1', name: 'Fabric Dept', parentId: 'company', headId: 'u-active', updatedAt: '2026-11-15T00:00:00Z' },
      { id: 'd2', name: 'Garment Dept', parentId: 'company', headId: null, updatedAt: '2026-11-15T00:00:00Z' },
    ];
    api.listAccounts.mockResolvedValue({
      users: [
        { id: 'u-active', displayName: 'Alice', email: 'alice@example.test', status: 'active', departmentId: 'd1', department: 'Fabric Dept', roleIds: ['role-sales@c1'], createdAt: null, lastLoginAt: null },
        { id: 'u-pending', displayName: 'Bob', email: 'bob@example.test', status: 'pending', departmentId: 'd1', department: 'Fabric Dept', roleIds: ['role-sales@c1'], createdAt: null, lastLoginAt: null },
        { id: 'u-disabled', displayName: 'Carol', email: 'carol@example.test', status: 'disabled', departmentId: 'd1', department: 'Fabric Dept', roleIds: ['role-sales@c1'], createdAt: null, lastLoginAt: null },
        { id: 'u-rejected', displayName: 'Dave', email: 'dave@example.test', status: 'rejected', departmentId: 'd1', department: 'Fabric Dept', roleIds: ['role-sales@c1'], createdAt: null, lastLoginAt: null },
      ],
      departments,
    });
    api.updateAccount.mockResolvedValue({});
    api.setRoles.mockResolvedValue({});
    root = createRoot(host);
    await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));

    // 1) Status pills (and department head pill) are translated in en-US with no CJK remnants
    const pillTexts = [...host.querySelectorAll('.mist-pill')].map(el => el.textContent?.trim());
    expect(pillTexts).toEqual(['Department head', 'Active', 'Awaiting approval', 'Disabled', 'Rejected']);
    expect(pillTexts.join(' ')).not.toMatch(/[\u4e00-\u9fff]/);

    // 2) Grant failure toast (:204) uses ASCII ": " instead of Chinese "：" and has zero CJK
    mockCtx.toasts = [];
    const aliceRow = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(el => el.textContent?.includes('Alice'))!;
    await act(async () => aliceRow.click());
    await act(async () => button('Grant access').click());
    expect(mockCtx.toasts).toHaveLength(1);
    const grantToast = mockCtx.toasts[0];
    expect(grantToast[1]).toBe('bad');
    expect(grantToast[0]).toContain(': grant failed');
    expect(grantToast[0]).not.toContain('：');
    expect(grantToast[0]).not.toMatch(/[\u4e00-\u9fff]/);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(': grant failed');

    // 3) Releasing old department headship failure toast is NOT overwritten by a green success toast
    mockCtx.toasts = [];
    api.updateDepartment.mockRejectedValueOnce(new Error('release head failed'));
    await act(async () => button('Edit profile & role').click());
    choose('Department', 'd2');
    await act(async () => button('Save').click());
    expect(mockCtx.toasts).toHaveLength(1);
    expect(mockCtx.toasts[0][1]).toBe('bad');
    expect(mockCtx.toasts[0][0]).toContain(': release head failed');
    expect(mockCtx.toasts[0][0]).not.toContain('：');
    expect(mockCtx.toasts[0][0]).not.toMatch(/[\u4e00-\u9fff]/);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(': release head failed');

    // 4) Assigning new department headship failure toast is NOT overwritten by a green success toast
    mockCtx.toasts = [];
    api.updateDepartment.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('set head failed'));
    await act(async () => aliceRow.click());
    await act(async () => button('Edit profile & role').click());
    choose('Department', 'd2');
    const headCheckbox = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => headCheckbox.click());
    await act(async () => button('Save').click());
    expect(mockCtx.toasts).toHaveLength(1);
    expect(mockCtx.toasts[0][1]).toBe('bad');
    expect(mockCtx.toasts[0][0]).toContain(': set head failed');
    expect(mockCtx.toasts[0][0]).not.toContain('：');
    expect(mockCtx.toasts[0][0]).not.toMatch(/[\u4e00-\u9fff]/);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(': set head failed');
  } finally {
    await act(async () => { setInterfaceLanguage('zh-CN'); });
  }
});

it('W121: aggregates partial submit failures into one bad toast without green overwrite and avoids malformed ".: " on invite+groupAssign failure in en-US', async () => {
  try {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
    act(() => root.unmount());
    mockCtx.companyId = undefined;
    const departments = [
      { id: 'company', name: 'HQ', parentId: null, updatedAt: '2026-11-15T00:00:00Z' },
      { id: 'd1', name: 'Fabric Dept', parentId: 'company', headId: null, updatedAt: '2026-11-15T00:00:00Z', businessAttributes: ['fabric_business'] },
    ];
    mockCtx.workspace = {
      workspace: { id: 'w-en', name: 'Demo Co', ownerId: 'owner', access: { canManageMembers: true } },
      state: { members: [], memberGroups: [] },
      changeMember: vi.fn().mockRejectedValue(new Error('grant denied')),
      run: vi.fn().mockRejectedValue(new Error('group assign denied')),
    };
    api.listAccounts.mockResolvedValue({ users: [], departments });
    api.listRoles.mockResolvedValue({ roles: [{ id: 'role-sales@c1', name: 'Sales', permissions: [], isSystem: true }] });
    api.createAccount.mockResolvedValueOnce({ userId: 'u-new', reactivated: false, invitation: { status: 'unavailable', message: 'Mail disabled' } });
    root = createRoot(host);
    await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));

    await act(async () => button('Create a new account').click());
    type(field('Name'), 'New Staff');
    type(field('Login email'), 'newstaff@example.test');
    choose('Account setup', 'invite');
    choose('Department', 'd1');
    choose('Position', 'role-sales@c1');
    mockCtx.toasts = [];
    await act(async () => button('Create account').click());

    expect(mockCtx.toasts).toHaveLength(1);
    const [text, tone] = mockCtx.toasts[0];
    expect(tone).toBe('bad');
    expect(text).toContain('grant denied');
    expect(text).toContain('group assign denied');
    expect(text).toContain(' (group assign denied)');
    expect(text).not.toContain('.: ');
    expect(text).not.toContain('：');
    expect(text).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    await act(async () => { setInterfaceLanguage('zh-CN'); });
  }
});

it('W121: translates AdminAccounts success/decision toasts and AdminRoles toasts in en-US with zero CJK', async () => {
  try {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
    act(() => root.unmount());
    mockCtx.companyId = 'c1';
    api.listAccounts.mockResolvedValue({
      users: [{ id: 'u1', displayName: 'Alice', email: 'alice@example.test', status: 'active', departmentId: 'd1', department: 'Dept', roleIds: ['role-sales@c1'] }],
      departments: [{ id: 'company', name: 'HQ', parentId: null }, { id: 'd1', name: 'Dept', parentId: 'company' }],
    });
    api.listRoles.mockResolvedValue({ roles: [{ id: 'role-sales@c1', name: 'Sales', permissions: ['orders:read'], isSystem: false }] });
    api.createRole.mockResolvedValueOnce({ role: { id: 'role-new', name: 'Merchandiser', permissions: ['orders:read'], isSystem: false } });
    root = createRoot(host);
    await act(async () => root.render(<MistRoot><ToastProvider><AdminRoles /></ToastProvider></MistRoot>));

    // Create custom role toast
    mockCtx.toasts = [];
    await act(async () => button('Create New Position').click());
    type(field('Position name'), 'Merchandiser');
    choose('Reference role', 'role-sales@c1');
    await act(async () => [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Create role'))!.click());
    expect(mockCtx.toasts).toHaveLength(1);
    expect(mockCtx.toasts[0][0]).toBe('Created role "Merchandiser". You can assign it to members under Accounts.');
    expect(mockCtx.toasts[0][0]).not.toMatch(/[\u4e00-\u9fff]/);

    // Grant access success toast in AdminAccounts (en-US, zero CJK)
    act(() => root.unmount());
    mockCtx.companyId = undefined;
    mockCtx.workspace = {
      workspace: { id: 'w-en', name: 'Demo Co', ownerId: 'owner', access: { canManageMembers: true } },
      state: { members: [], memberGroups: [] },
      changeMember: vi.fn().mockResolvedValue({}),
      run: undefined,
    };
    root = createRoot(host);
    await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));
    mockCtx.toasts = [];
    const aliceRow = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(el => el.textContent?.includes('Alice'))!;
    await act(async () => aliceRow.click());
    await act(async () => button('Grant access').click());
    expect(mockCtx.toasts).toHaveLength(1);
    expect(mockCtx.toasts[0][0]).toBe('Granted access to this company');
    expect(mockCtx.toasts[0][0]).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    await act(async () => { setInterfaceLanguage('zh-CN'); });
  }
});

it('W122: translates AdminAccounts validation errors and AdminRoles drawers/dialogs in en-US without CJK or fullwidth parens', async () => {
  const HAS_ZH = /[\u4e00-\u9fff]/;
  const HAS_FW_PAREN = /[（）]/;
  try {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
    act(() => root.unmount());
    mockCtx.companyId = 'c1';
    api.listAccounts.mockResolvedValue({
      users: [{ id: 'u1', displayName: 'Alice', email: 'alice@example.test', status: 'active', departmentId: 'd1', department: 'Dept', roleIds: ['role-custom@c1'] }],
      departments: [{ id: 'company', name: 'HQ', parentId: null }, { id: 'd1', name: 'Dept', parentId: 'company' }],
    });
    api.listRoles.mockResolvedValue({
      roles: [
        { id: 'role-sales@c1', name: 'Sales', permissions: ['orders:read'], isSystem: true },
        { id: 'role-custom@c1', name: 'Merchandiser', permissions: ['orders:read'], isSystem: false },
      ],
    });
    api.listPermissions.mockResolvedValue({
      permissions: [
        { id: 'p1', scope: 'orders:read', description: null },
        { id: 'p2', scope: 'orders:write', description: null },
      ],
    });
    root = createRoot(host);
    await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));

    // 1) Missing role
    await act(async () => button('Create a new account').click());
    await act(async () => button('Create account').click());
    let banner = document.querySelector('.mist-drawer .mist-banner')!;
    expect(banner.textContent).toContain('Select a role');
    expect(banner.textContent).not.toMatch(HAS_ZH);
    expect(banner.textContent).not.toMatch(HAS_FW_PAREN);

    // 2) Missing department for business role
    choose('Position', 'role-sales@c1');
    await act(async () => button('Create account').click());
    banner = document.querySelector('.mist-drawer .mist-banner')!;
    expect(banner.textContent).toContain('Select a department (cannot assign directly to company)');
    expect(banner.textContent).not.toMatch(HAS_ZH);
    expect(banner.textContent).not.toMatch(HAS_FW_PAREN);

    // 3) Weak initial password
    choose('Department', 'd1');
    type(field('Name'), 'Bob');
    type(field('Login email'), 'bob@example.test');
    type(field('Initial password'), 'short');
    await act(async () => button('Create account').click());
    banner = document.querySelector('.mist-drawer .mist-banner')!;
    expect(banner.textContent).toContain('Initial password must be at least 8 characters and include letters and numbers');
    expect(banner.textContent).not.toMatch(HAS_ZH);
    expect(banner.textContent).not.toMatch(HAS_FW_PAREN);

    // 4) AdminRoles: permission save button, create/rename drawers, delete role dialog with holders
    act(() => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(<MistRoot><ToastProvider><AdminRoles /></ToastProvider></MistRoot>));

    // Rename drawer title
    const editBtn = host.querySelector<HTMLButtonElement>('button[aria-label=\'Edit "Merchandiser"\']')!;
    await act(async () => editBtn.click());
    let drawerEl = document.querySelector('.mist-drawer')!;
    expect(drawerEl.textContent).toContain('Edit "Merchandiser"');
    expect(drawerEl.textContent).not.toMatch(HAS_ZH);
    expect(drawerEl.textContent).not.toMatch(HAS_FW_PAREN);
    await act(async () => button('Cancel').click());

    // Create drawer validation, reference select options, and button text
    await act(async () => button('Create New Position').click());
    await act(async () => [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Create role'))!.click());
    drawerEl = document.querySelector('.mist-drawer')!;
    const createBanner = drawerEl.querySelector('.mist-banner')!;
    expect(createBanner.textContent).toContain('Enter a role name');
    expect(createBanner.textContent).not.toMatch(HAS_ZH);
    expect(createBanner.textContent).not.toMatch(HAS_FW_PAREN);
    const refSelect = drawerEl.querySelector<HTMLSelectElement>('select[aria-label="Reference role"]')!;
    const refLabels = [...refSelect.options].map(o => o.textContent);
    expect(refLabels).toContain('Start from blank');
    expect(refLabels).toContain('Common role · Merchandiser');
    expect(refLabels).toContain('Common role · Documents & customs');
    expect(refLabels).toContain('Common role · Cashier');
    expect(refLabels).toContain('Common role · Accountant');
    expect(refLabels).toContain('Common role · HR & admin');
    expect(refLabels).toContain('Common role · Read-only view');
    for (const label of refLabels) {
      expect(label).not.toMatch(HAS_ZH);
      expect(label).not.toMatch(HAS_FW_PAREN);
    }
    const createFoot = drawerEl.querySelector('.mist-drawer-foot')!;
    expect(createFoot.textContent).toContain('Create role (0 permissions)');
    expect(createFoot.textContent).not.toMatch(HAS_ZH);
    expect(createFoot.textContent).not.toMatch(HAS_FW_PAREN);
    const roleTableHeaders = [...host.querySelectorAll('th, [role="columnheader"]')].map(th => th.textContent?.trim());
    expect(roleTableHeaders).toContain('Active');
    expect(roleTableHeaders.join(' ')).not.toMatch(HAS_ZH);
    type(field('Position name'), 'QA Lead');
    await act(async () => [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Create role'))!.click());
    expect(drawerEl.querySelector('.mist-banner')!.textContent).toContain('Select at least one permission');
    expect(drawerEl.querySelector('.mist-banner')!.textContent).not.toMatch(HAS_ZH);
    expect(drawerEl.querySelector('.mist-drawer-foot')!.textContent).toContain('Create role (0 permissions)');
    await act(async () => button('Cancel').click());
    const discardBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Discard'));
    if (discardBtn) await act(async () => discardBtn.click());

    // Permission editor save button (+1 · -0)
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Adjustment permission')!.click());
    const ordersRow = [...document.querySelectorAll<HTMLElement>('.mist-drawer .mist-row')]
      .find(el => el.querySelector('span')?.textContent?.trim() === 'Orders')!;
    const processBtn = [...ordersRow.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === 'Process')!;
    await act(async () => processBtn.click());
    const savePermBtn = [...document.querySelectorAll('.mist-drawer button')].find(b => b.textContent?.includes('Save (+'))!;
    expect(savePermBtn.textContent?.trim()).toBe('Save (+1 · -0)');
    expect(savePermBtn.textContent).not.toMatch(HAS_ZH);
    expect(savePermBtn.textContent).not.toMatch(HAS_FW_PAREN);
    await act(async () => button('Cancel').click());
    const discardBtn2 = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Discard'));
    if (discardBtn2) await act(async () => discardBtn2.click());

    // Delete dialog with holder using half-width parens
    const delBtn = host.querySelector<HTMLButtonElement>('button[aria-label=\'Delete "Merchandiser"\']')!;
    await act(async () => delBtn.click());
    const delDialog = getByRole(document.body, 'dialog');
    expect(delDialog.textContent).toContain('Delete role "Merchandiser"?');
    expect(delDialog.textContent).toContain('1 member(s) still hold this role');
    expect(delDialog.textContent).toContain('Alice (Active)');
    expect(delDialog.textContent).not.toMatch(HAS_ZH);
    expect(delDialog.textContent).not.toMatch(HAS_FW_PAREN);
  } finally {
    await act(async () => { setInterfaceLanguage('zh-CN'); });
  }
});

it('W148: locks expectedRevision at openForm time for workspace.run member.groups.set across background bumps, retries, 0 boundary, consumed/anti-regression, legacy undefined mock, and scope switch', async () => {
  const run = vi.fn();
  api.listAccounts.mockResolvedValue({
    users: [],
    departments: [
      { id: 'company', name: '公司', parentId: null, updatedAt: '2026-11-15T00:00:00Z' },
      { id: 'd1', name: '面料业务部', parentId: 'company', headId: null, updatedAt: '2026-11-15T00:00:00Z', businessAttributes: ['fabric_business'] },
    ],
  });
  api.listRoles.mockResolvedValue({ roles: [{ id: 'role-sales@c1', name: '业务员', permissions: [], isSystem: true }] });
  api.createAccount.mockResolvedValue({ userId: 'u-new' });
  const renderView = () => act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));
  const fillAndSubmit = async (email: string) => {
    type(field('姓名'), '新同事');
    type(field('登录邮箱'), email);
    choose('账号开通方式', 'invite');
    choose('岗位', 'role-sales@c1');
    choose('任职部门', 'd1');
    await act(async () => { button('创建账号').click(); });
  };

  // Remount with revision 5 and workspace.run mock
  act(() => root.unmount());
  root = createRoot(host);
  mockCtx.workspace = { workspace: { id: 'ws-aa-1', name: 'Demo', ownerId: 'owner', revision: 5, access: { canManageMembers: true } }, state: { members: [], memberGroups: [] }, changeMember: undefined, run };
  await renderView();

  // Open drawer at rev 5, background bumps to 6, submit still sends rev 5
  await act(async () => { button('新建账号').click(); });
  mockCtx.workspace = { ...mockCtx.workspace, workspace: { ...mockCtx.workspace.workspace, revision: 6 } };
  await renderView();
  api.createAccount.mockRejectedValueOnce(new Error('后端暂不可用'));
  await fillAndSubmit('aa1@example.com');
  // Retry after failure keeps the same openForm revision 5
  run.mockResolvedValueOnce({ result: {} }); // no receipt.revision -> consumes 5
  await act(async () => { button('创建账号').click(); });
  expect(run).toHaveBeenLastCalledWith({ type: 'member.groups.set', payload: { userId: 'u-new', groups: ['fabric'] } }, { expectedRevision: 5 });

  // Prop still 5 -> consumed 5 omits expectedRevision
  mockCtx.workspace = { ...mockCtx.workspace, workspace: { ...mockCtx.workspace.workspace, revision: 5 } };
  await renderView();
  await act(async () => { button('新建账号').click(); });
  run.mockResolvedValueOnce({ revision: 9 });
  await fillAndSubmit('aa2@example.com');
  expect(run).toHaveBeenLastCalledWith({ type: 'member.groups.set', payload: { userId: 'u-new', groups: ['fabric'] } });
  expect(run.mock.calls.at(-1)).toHaveLength(1);

  // Monotonic anti-regression: receipt 9 holds against prop 4
  mockCtx.workspace = { ...mockCtx.workspace, workspace: { ...mockCtx.workspace.workspace, revision: 4 } };
  await renderView();
  await act(async () => { button('新建账号').click(); });
  run.mockResolvedValueOnce({ result: {} });
  await fillAndSubmit('aa3@example.com');
  expect(run).toHaveBeenLastCalledWith({ type: 'member.groups.set', payload: { userId: 'u-new', groups: ['fabric'] } }, { expectedRevision: 9 });

  // Scope switch closes open drawer and resets lock; revision 0 boundary
  await act(async () => { button('新建账号').click(); });
  expect(document.querySelector('.mist-drawer')).toBeTruthy();
  mockCtx.workspace = { ...mockCtx.workspace, workspace: { ...mockCtx.workspace.workspace, id: 'ws-aa-2', revision: 0 } };
  await renderView();
  expect(document.querySelector('.mist-drawer')).toBeNull();
  await act(async () => { button('新建账号').click(); });
  run.mockResolvedValueOnce({ result: {} });
  await fillAndSubmit('aa4@example.com');
  expect(run).toHaveBeenLastCalledWith({ type: 'member.groups.set', payload: { userId: 'u-new', groups: ['fabric'] } }, { expectedRevision: 0 });

  // Legacy undefined revision mock -> single-arg call
  mockCtx.workspace = { ...mockCtx.workspace, workspace: { id: 'ws-aa-3', name: 'Legacy', ownerId: 'owner', access: { canManageMembers: true } } };
  await renderView();
  await act(async () => { button('新建账号').click(); });
  run.mockResolvedValueOnce({ result: {} });
  await fillAndSubmit('aa5@example.com');
  expect(run.mock.calls.at(-1)).toHaveLength(1);
});

it('W148-R2 NIT-2: preserves openForm expectedRevision across confirmInitialManager secondary confirmation and background bump', async () => {
  const run = vi.fn().mockResolvedValue({ result: {} });
  api.listAccounts.mockResolvedValue({
    users: [],
    capabilities: { canAppointInitialGeneralManager: true },
    departments: [
      { id: 'company', name: '公司', parentId: null, updatedAt: '2026-11-15T00:00:00Z' },
      { id: 'd1', name: '面料业务部', parentId: 'company', headId: null, updatedAt: '2026-11-15T00:00:00Z', businessAttributes: ['fabric_business'] },
    ],
  });
  api.listRoles.mockResolvedValue({
    roles: [{ id: 'role-super-admin@c1', code: 'role-super-admin', name: '总经理', permissions: ['*'], isSystem: true }],
  });
  api.createAccount.mockResolvedValue({ userId: 'u-gm' });
  const renderView = () => act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));
  act(() => root.unmount());
  root = createRoot(host);
  mockCtx.workspace = {
    workspace: { id: 'ws-gm-1', name: 'Demo', ownerId: 'owner', revision: 2, access: { canManageMembers: true } },
    state: { members: [], memberGroups: [] },
    changeMember: undefined,
    run,
  };
  await renderView();
  const authMod = await import('../../runtime/auth');
  const spy = vi.spyOn(authMod, 'useMistSession').mockReturnValue({
    sessionKey: 'gm-sess',
    user: { id: 'hr-user', companyId: 'c1' },
    hasRole: (r: string) => r !== 'owner',
    hasPermission: () => true,
  } as any);
  try {
    await renderView();
    await act(async () => { button('新建账号').click(); });
    type(field('姓名'), '新总经理');
    type(field('登录邮箱'), 'gm@example.com');
    choose('账号开通方式', 'invite');
    choose('岗位', 'role-super-admin@c1');
    choose('任职部门', 'd1');
    await act(async () => { button('创建账号').click(); });
    const confirmDialog = getByRole(document.body, 'dialog', { name: '指定首位总经理' });
    // Background bumps rev 2 -> 7 while confirmation dialog is open
    mockCtx.workspace = { ...mockCtx.workspace, workspace: { ...mockCtx.workspace.workspace, revision: 7 } };
    await renderView();
    await act(async () => { getByRole(confirmDialog, 'button', { name: '确认指定' }).click(); });
    expect(run).toHaveBeenLastCalledWith({ type: 'member.groups.set', payload: { userId: 'u-gm', groups: ['fabric'] } }, { expectedRevision: 2 });
  } finally {
    spy.mockRestore();
  }
});

it('W162 P2-1: surfaces team directory read failure without blocking account list rendering', async () => {
  act(() => root.unmount());
  root = createRoot(host);
  api.listAccounts.mockResolvedValueOnce({
    users: [{ id: 'u-lin', displayName: 'Lin', email: 'lin@example.com', status: 'active', departmentId: 'd1', department: '业务部', roleIds: ['role-sales@c1'] }],
    departments: [{ id: 'company', name: '公司', parentId: null }, { id: 'd1', name: '业务部', parentId: 'company' }],
  });
  api.teams.mockRejectedValueOnce(new Error('小组服务暂不可用'));
  await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));
  expect(host.textContent).toContain('小组归属读取未完成');
  expect(host.textContent).toContain('小组服务暂不可用');
  expect(host.textContent).toContain('Lin');
  expect(host.textContent).not.toContain('账号读取失败');
});

it('W175 P1: uses Asia/Shanghai business date for audit CSV export filename across UTC midnight', async () => {
  bindBusinessClock({ mode: 'fixed', at: '2026-12-20T18:00:00.000Z', timezone: 'Asia/Shanghai' });
  api.auditLogs.mockResolvedValue({ logs: [], total: 0 });
  api.exportAuditLogs.mockResolvedValue(new Blob(['id\n1\n'], { type: 'text/csv' }));
  const origCreateObjectURL = (URL as any).createObjectURL;
  const origRevokeObjectURL = (URL as any).revokeObjectURL;
  (URL as any).createObjectURL = vi.fn(() => 'blob:mock-audit');
  (URL as any).revokeObjectURL = vi.fn();
  const downloaded: string[] = [];
  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloaded.push(this.download);
  });
  try {
    act(() => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(<MistRoot><ToastProvider><AdminAuditLog /></ToastProvider></MistRoot>));
    await act(async () => button('导出 CSV').click());
    expect(downloaded).toEqual(['审计日志-2026-12-21.csv']);
  } finally {
    clickSpy.mockRestore();
    (URL as any).createObjectURL = origCreateObjectURL;
    (URL as any).revokeObjectURL = origRevokeObjectURL;
    bindBusinessClock(undefined);
  }
});

it('W175 P1: double-submit lock and scope-switch guard prevent duplicate resetPassword and stale temporary password dialog', async () => {
  let activeSession = { sessionKey: 'sess-a', user: { id: 'owner-a', companyId: 'c1' }, hasRole: () => true, hasPermission: () => true };
  const spy = vi.spyOn(authMod, 'useMistSession').mockImplementation(() => activeSession as any);
  const renderView = async () => {
    await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));
  };
  let resolveReset!: (value: { temporaryPassword: string }) => void;
  api.resetPassword.mockImplementationOnce(() => new Promise(resolve => { resolveReset = resolve; }));
  api.listAccounts.mockResolvedValue({
    users: [{ id: 'u-target', displayName: 'Alice', email: 'alice@example.test', status: 'active', departmentId: 'd1', department: '业务部', roleIds: ['role-sales@c1'] }],
    departments: [{ id: 'company', name: '公司', parentId: null }, { id: 'd1', name: '业务部', parentId: 'company' }],
  });
  try {
    await renderView();
    const row = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(el => el.textContent?.includes('Alice'))!;
    await act(async () => row.click());
    await act(async () => button('重置密码').click());
    const confirmBtn = getByRole(getByRole(document.body, 'dialog', { name: '重置密码' }), 'button', { name: '确认' });
    // Trigger two rapid clicks synchronously before React re-renders disabled/loading state
    await act(async () => { confirmBtn.click(); confirmBtn.click(); });
    expect(api.resetPassword).toHaveBeenCalledTimes(1);

    // Switch company/session before resetPassword resolves
    activeSession = { sessionKey: 'sess-b', user: { id: 'owner-b', companyId: 'c2' }, hasRole: () => true, hasPermission: () => true };
    await renderView();
    await act(async () => { resolveReset({ temporaryPassword: 'LEAKED-PASSWORD-99' }); await Promise.resolve(); });
    expect(document.body.textContent).not.toContain('LEAKED-PASSWORD-99');
    expect(document.body.textContent).not.toContain('临时密码');
  } finally {
    spy.mockRestore();
  }
});

it('W175 P1: double-submit lock and scope-switch guard protect AdminRoles save/saveDraft/remove', async () => {
  let activeSession = { sessionKey: 'role-a', user: { id: 'owner-a', companyId: 'c1' }, hasRole: () => true, hasPermission: () => true };
  const spy = vi.spyOn(authMod, 'useMistSession').mockImplementation(() => activeSession as any);
  const renderView = async () => {
    await act(async () => root.render(<MistRoot><ToastProvider><AdminRoles /></ToastProvider></MistRoot>));
  };
  let resolveCreate!: (value: any) => void;
  api.createRole.mockImplementationOnce(() => new Promise(resolve => { resolveCreate = resolve; }));
  api.deleteRole.mockImplementationOnce(() => new Promise(() => {}));
  api.listRoles.mockResolvedValue({
    roles: [{ id: 'role-custom@c1', name: '跟单员', permissions: ['orders:read'], isSystem: false }],
  });
  try {
    await renderView();
    // Double-submit guard on createRole (saveDraft)
    await act(async () => button('新建岗位').click());
    type(field('岗位名称'), '新岗位');
    choose('参照岗位', 'role-custom@c1');
    const createBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('创建岗位'))!;
    await act(async () => { createBtn.click(); createBtn.click(); });
    expect(api.createRole).toHaveBeenCalledTimes(1);

    // Switch session before createRole resolves -> no stale toast
    mockCtx.toasts = [];
    activeSession = { sessionKey: 'role-b', user: { id: 'owner-b', companyId: 'c2' }, hasRole: () => true, hasPermission: () => true };
    await renderView();
    await act(async () => { resolveCreate({ ok: true }); await Promise.resolve(); });
    expect(mockCtx.toasts).toHaveLength(0);

    // Double-submit guard on deleteRole (remove)
    const delBtn = host.querySelector<HTMLButtonElement>('button[aria-label="删除「跟单员」"]')!;
    await act(async () => delBtn.click());
    const confirmDel = getByRole(getByRole(document.body, 'dialog'), 'button', { name: '删除岗位' });
    await act(async () => { confirmDel.click(); confirmDel.click(); });
    expect(api.deleteRole).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

it('W175 P2: preserves dynamic Select option labels and raw Error.message in en-US, and enforces maxLength attributes', async () => {
  try {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
    act(() => root.unmount());
    // Use Chinese strings that exist in en-US catalogue as business names / Error.message
    // to prove neither Select nor Banner translates dynamic data.
    api.listAccounts.mockResolvedValue({
      users: [
        { id: 'u-dyn', displayName: '状态', email: 'dyn@example.test', status: 'pending', departmentId: 'd1', department: '业务部', roleIds: [] },
      ],
      departments: [{ id: 'company', name: 'HQ', parentId: null }, { id: 'd1', name: '业务部', parentId: 'company' }],
    });
    api.listRoles.mockResolvedValue({
      roles: [{ id: 'role-dyn@c1', name: '保存', permissions: ['orders:read'], isSystem: false }],
    });
    api.createAccount.mockRejectedValueOnce(new Error('保存'));
    root = createRoot(host);
    await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));

    // Drawer title/sub preserve dynamic displayName ('状态' must NOT become 'Status')
    const row = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(el => el.textContent?.includes('dyn@example.test'))!;
    await act(async () => row.click());
    const detailDrawer = document.querySelector('.mist-drawer')!;
    expect(detailDrawer.querySelector('.mist-drawer-h b')?.textContent).toBe('状态');

    // Reject reason maxLength=500
    await act(async () => button('Reject').click());
    const rejectArea = document.querySelector<HTMLTextAreaElement>('.mist-dialog textarea')!;
    expect(rejectArea.maxLength).toBe(500);
    await act(async () => button('Cancel').click());

    // Create account drawer: displayName maxLength=120, email maxLength=254, JobSelect preserves '保存'
    await act(async () => button('Create a new account').click());
    const nameInput = field('Name');
    const emailInput = field('Login email');
    expect(nameInput.maxLength).toBe(120);
    expect(emailInput.maxLength).toBe(254);
    const jobSelect = document.querySelector<HTMLSelectElement>('select[aria-label="Position"]')!;
    expect([...jobSelect.options].some(o => o.textContent?.endsWith(' · 保存'))).toBe(true);
    expect([...jobSelect.options].some(o => o.textContent?.endsWith(' · Save'))).toBe(false);

    // Dynamic Error.message ('保存') in formError Banner must NOT be translated to 'Save'
    type(nameInput, 'Test User');
    type(emailInput, 'test@example.test');
    type(field('Initial password'), 'safe-pass-1');
    choose('Department', 'd1');
    choose('Position', 'role-dyn@c1');
    await act(async () => button('Create account').click());
    const errBanner = document.querySelector('.mist-drawer .mist-banner')!;
    expect(errBanner.querySelector('p')?.textContent).toBe('保存');

    // AdminRoles reference role select preserves dynamic role name '保存'
    act(() => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(<MistRoot><ToastProvider><AdminRoles /></ToastProvider></MistRoot>));
    await act(async () => button('Create New Position').click());
    const refSelect = document.querySelector<HTMLSelectElement>('select[aria-label="Reference role"]')!;
    expect([...refSelect.options].some(o => o.textContent === '保存')).toBe(true);
    expect([...refSelect.options].some(o => o.textContent === 'Save')).toBe(false);
  } finally {
    await act(async () => { setInterfaceLanguage('zh-CN'); });
  }
});

it('W175-R2: aborts second updateDepartment after scope switch during first updateDepartment', async () => {
  let activeSession = { sessionKey: 'sess-d1', user: { id: 'owner-a', companyId: 'c1' }, hasRole: () => true, hasPermission: () => true };
  const spy = vi.spyOn(authMod, 'useMistSession').mockImplementation(() => activeSession as any);
  let resolveFirstDept!: (value: any) => void;
  api.updateDepartment.mockReset();
  api.updateDepartment
    .mockImplementationOnce(() => new Promise(resolve => { resolveFirstDept = resolve; }))
    .mockResolvedValueOnce({});
  api.saveAccountAssignment.mockResolvedValueOnce({});
  api.listAccounts.mockResolvedValue({
    users: [{ id: 'u-head', displayName: 'Head User', email: 'head@example.test', status: 'active', departmentId: 'd1', department: 'Dept 1', roleIds: ['role-sales@c1'] }],
    departments: [
      { id: 'company', name: 'HQ', parentId: null, updatedAt: '2026-12-01T00:00:00Z' },
      { id: 'd1', name: 'Dept 1', parentId: 'company', headId: 'u-head', updatedAt: '2026-12-01T00:00:00Z' },
      { id: 'd2', name: 'Dept 2', parentId: 'company', headId: null, updatedAt: '2026-12-01T00:00:00Z' },
    ],
  });
  const renderView = async () => {
    await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));
  };
  try {
    await renderView();
    const row = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(el => el.textContent?.includes('Head User'))!;
    await act(async () => row.click());
    await act(async () => button('修改资料与岗位').click());
    choose('任职部门', 'd2');
    const headCheckbox = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => headCheckbox.click());
    await act(async () => button('保存').click());
    expect(api.updateDepartment).toHaveBeenCalledTimes(1);

    // Switch session/company while first updateDepartment is in flight
    activeSession = { sessionKey: 'sess-d2', user: { id: 'owner-b', companyId: 'c2' }, hasRole: () => true, hasPermission: () => true };
    await renderView();
    await act(async () => { resolveFirstDept({}); await Promise.resolve(); });
    // Second updateDepartment for target department must NOT fire after scope switch
    expect(api.updateDepartment).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

it('W175-R2: revokes audit CSV object URL immediately when click throws and cleans up pending revoke on unmount', async () => {
  api.auditLogs.mockResolvedValue({ logs: [], total: 0 });
  api.exportAuditLogs.mockResolvedValue(new Blob(['id\n1\n'], { type: 'text/csv' }));
  const origCreateObjectURL = (URL as any).createObjectURL;
  const origRevokeObjectURL = (URL as any).revokeObjectURL;
  const revokeSpy = vi.fn();
  (URL as any).createObjectURL = vi.fn(() => 'blob:mock-r2');
  (URL as any).revokeObjectURL = revokeSpy;
  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click');
  try {
    // Case 1: link.click() throws -> revoke immediately
    clickSpy.mockImplementationOnce(() => { throw new Error('download blocked'); });
    act(() => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(<MistRoot><ToastProvider><AdminAuditLog /></ToastProvider></MistRoot>));
    await act(async () => button('导出 CSV').click());
    expect(revokeSpy).toHaveBeenCalledWith('blob:mock-r2');
    expect(revokeSpy).toHaveBeenCalledTimes(1);

    // Case 2: unmount before deferred timer fires -> pending revoke runs immediately on unmount
    vi.useFakeTimers();
    try {
      revokeSpy.mockClear();
      clickSpy.mockImplementationOnce(() => {});
      await act(async () => { button('导出 CSV').click(); await Promise.resolve(); });
      expect(revokeSpy).toHaveBeenCalledTimes(0);
      act(() => root.unmount());
      expect(revokeSpy).toHaveBeenCalledWith('blob:mock-r2');
      expect(revokeSpy).toHaveBeenCalledTimes(1);
      vi.runAllTimers();
      expect(revokeSpy).toHaveBeenCalledTimes(1);
      root = createRoot(host);
    } finally {
      vi.useRealTimers();
    }
  } finally {
    clickSpy.mockRestore();
    (URL as any).createObjectURL = origCreateObjectURL;
    (URL as any).revokeObjectURL = origRevokeObjectURL;
  }
});

it('W175-R2: preserves dynamic team checkbox label in en-US mode', async () => {
  try {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
    act(() => root.unmount());
    api.listAccounts.mockResolvedValue({
      users: [],
      departments: [{ id: 'company', name: 'HQ', parentId: null }, { id: 'd1', name: 'Dept 1', parentId: 'company' }],
    });
    api.teams.mockResolvedValue({
      teams: [{ id: 't1', name: '状态', departmentId: 'd1', department: 'Dept 1', status: 'active', members: [] }],
    });
    root = createRoot(host);
    await act(async () => root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>));
    await act(async () => button('Create a new account').click());
    let checkLabels = [...document.querySelectorAll('.mist-drawer label.mist-check')].map(el => el.textContent?.trim());
    expect(checkLabels).toContain('状态 · Dept 1');
    expect(checkLabels.join(' ')).not.toContain('Status');
    choose('Department', 'd1');
    checkLabels = [...document.querySelectorAll('.mist-drawer label.mist-check')].map(el => el.textContent?.trim());
    expect(checkLabels).toContain('状态');
    expect(checkLabels).not.toContain('Status');
  } finally {
    await act(async () => { setInterfaceLanguage('zh-CN'); });
  }
});
