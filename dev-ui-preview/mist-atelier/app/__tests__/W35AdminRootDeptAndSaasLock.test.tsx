// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';

const orgApi = vi.hoisted(() => ({
  listAccounts: vi.fn(),
  listRoles: vi.fn(),
  listPermissions: vi.fn(),
  teams: vi.fn(),
  createAccount: vi.fn(),
  saveAccountAssignment: vi.fn(),
  updateDepartment: vi.fn(),
}));

const platformApi = vi.hoisted(() => ({
  list: vi.fn(),
  members: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  addMember: vi.fn(),
  removeMember: vi.fn(),
  resendMember: vi.fn(),
  companySettings: vi.fn(),
}));

const authState = vi.hoisted(() => ({
  sessionKey: 'sess-1',
  user: { id: 'boss-1', companyId: 'c1', platformRole: 'platform_admin' as string | null },
  hasRole: () => true,
  hasPermission: () => true,
  refresh: vi.fn(async () => undefined),
}));

const navState = vi.hoisted(() => ({
  route: { view: 'admin-panel' } as any,
  go: vi.fn(),
}));

vi.mock('../runtime/organization', async orig => ({
  ...(await orig<typeof import('../runtime/organization')>()),
  organizationApi: orgApi,
}));
vi.mock('../runtime/platformAdmin', () => ({
  platformAdminApi: platformApi,
  enterCompanyManagement: vi.fn(async () => undefined),
}));
vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => ({ workspace: null, state: null }),
}));
vi.mock('../runtime/auth', () => ({
  useMistSession: () => authState,
  useOptionalMistSession: () => authState,
}));
vi.mock('../nav', () => ({
  useNav: () => ({ route: navState.route, go: navState.go }),
}));

import { AdminAccounts } from '../pages/modules/AdminAccounts';
import { SaasAdminPage } from '../pages/SaasAdminPage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const findButton = (text: string) =>
  [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === text);

function setInput(label: string, value: string) {
  const el = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function setSelect(label: string, value: string) {
  const el = document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

const wait = (fn: () => void) =>
  vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    fn();
  });

beforeEach(() => {
  for (const mock of Object.values(orgApi)) mock.mockReset();
  for (const mock of Object.values(platformApi)) mock.mockReset();
  authState.sessionKey = 'sess-1';
  authState.user = { id: 'boss-1', companyId: 'c1', platformRole: 'platform_admin' };
  authState.refresh.mockReset().mockResolvedValue(undefined);
  navState.route = { view: 'admin-panel' };
  navState.go.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = '';
});

describe('Wave 35 Track 3: AdminAccounts 根部门归一化', () => {
  it('存量根部门总经理打开「修改资料与岗位」自动将 departmentId 归一化为空并提交 null，不撞 400 且未改时不误判脏态', async () => {
    orgApi.listAccounts.mockResolvedValue({
      users: [
        {
          id: 'boss-1',
          displayName: '林总',
          email: 'boss@demo.invalid',
          status: 'active',
          roleIds: ['role-super-admin@c1'],
          roles: ['总经理'],
          departmentId: 'dept-company@c1',
          department: '公司',
          lastLoginAt: null,
          createdAt: '2026-10-01T00:00:00Z',
        },
      ],
      departments: [
        { id: 'dept-company@c1', name: '公司', parentId: null, updatedAt: '2026-10-01T00:00:00Z' },
      ],
      capabilities: { canAppointInitialGeneralManager: false },
    });
    orgApi.listRoles.mockResolvedValue({
      roles: [
        { id: 'role-super-admin@c1', name: '总经理', description: null, isSystem: true, permissions: ['*'] },
        { id: 'role-sales@c1', name: '业务员', description: null, isSystem: true, permissions: ['orders:read'] },
      ],
    });
    orgApi.teams.mockResolvedValue({ teams: [] });
    orgApi.saveAccountAssignment.mockResolvedValue({ ok: true });

    await act(async () => {
      root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>);
    });
    await wait(() => expect(host.textContent).toContain('林总'));

    const row = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(el => el.textContent?.includes('林总'))!;
    await act(async () => row.click());
    await act(async () => findButton('修改资料与岗位')!.click());

    // 1) 打开表单时部门已归一化为 ''（对应「公司顶层（不限业务部门）」）
    const deptSelect = document.querySelector<HTMLSelectElement>('select[aria-label="任职部门"]')!;
    expect(deptSelect.value).toBe('');
    expect(deptSelect.options[0]?.textContent?.trim()).toBe('公司顶层（不限业务部门）');

    // 2) 未做修改直接点取消不会误弹未保存提示框
    await act(async () => findButton('取消')!.click());
    expect(document.body.textContent).not.toContain('离开此页面');

    // 3) 再次打开改姓名并点保存 → 提交 departmentId: null（绝不提交 dept-company@c1）
    await act(async () => findButton('修改资料与岗位')!.click());
    await act(async () => setInput('姓名', '林总更名'));
    await act(async () => findButton('保存')!.click());

    await wait(() => expect(orgApi.saveAccountAssignment).toHaveBeenCalledTimes(1));
    expect(orgApi.saveAccountAssignment).toHaveBeenCalledWith('boss-1', {
      displayName: '林总更名',
      email: 'boss@demo.invalid',
      departmentId: null,
      roles: ['role-super-admin@c1'],
    });
    expect(orgApi.updateDepartment).not.toHaveBeenCalled();
  });

  it('非顶层业务员若存量指向根部门，归一化为未选且仍严格拦截空部门提交，选择子部门后方可保存', async () => {
    orgApi.listAccounts.mockResolvedValue({
      users: [
        {
          id: 'sales-1',
          displayName: '周跟单',
          email: 'sales@demo.invalid',
          status: 'active',
          roleIds: ['role-sales@c1'],
          roles: ['业务员'],
          departmentId: 'dept-company@c1',
          department: '公司',
          lastLoginAt: null,
          createdAt: '2026-10-01T00:00:00Z',
        },
      ],
      departments: [
        { id: 'dept-company@c1', name: '公司', parentId: null, updatedAt: '2026-10-01T00:00:00Z' },
        { id: 'dept-sales', name: '面料业务部', parentId: 'dept-company@c1', updatedAt: '2026-10-01T00:00:00Z' },
      ],
    });
    orgApi.listRoles.mockResolvedValue({
      roles: [{ id: 'role-sales@c1', name: '业务员', description: null, isSystem: true, permissions: ['orders:read'] }],
    });
    orgApi.teams.mockResolvedValue({ teams: [] });
    orgApi.saveAccountAssignment.mockResolvedValue({ ok: true });

    await act(async () => {
      root.render(<MistRoot><ToastProvider><AdminAccounts /></ToastProvider></MistRoot>);
    });
    await wait(() => expect(host.textContent).toContain('周跟单'));

    const row = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(el => el.textContent?.includes('周跟单'))!;
    await act(async () => row.click());
    await act(async () => findButton('修改资料与岗位')!.click());

    // 未选子部门直接保存 → 前端拦截，绝不放行提交
    await act(async () => findButton('保存')!.click());
    expect(document.body.textContent).toContain('请选择任职部门（不能直接归属公司）');
    expect(orgApi.saveAccountAssignment).not.toHaveBeenCalled();

    // 选择合法子部门后可正常保存
    await act(async () => setSelect('任职部门', 'dept-sales'));
    await act(async () => findButton('保存')!.click());
    await wait(() => expect(orgApi.saveAccountAssignment).toHaveBeenCalledTimes(1));
    expect(orgApi.saveAccountAssignment).toHaveBeenCalledWith('sales-1', expect.objectContaining({
      departmentId: 'dept-sales',
      roles: ['role-sales@c1'],
    }));
  });
});

describe('Wave 35 Track 3: SaasAdminPage 同步 busyRef 锁与无条件释放', () => {
  const company = {
    id: 'c1',
    name: '雾织贸易',
    slug: 'mistweave',
    status: 'active',
    plan: 'standard',
    seatLimit: 10,
    members: 2,
    workspaces: 1,
    createdAt: '2026-10-19T00:00:00Z',
  };

  beforeEach(() => {
    platformApi.list.mockResolvedValue({ companies: [company] });
    platformApi.members.mockResolvedValue({
      members: [{ userId: 'u2', displayName: '陈业务', email: 'chen@demo.invalid', memberStatus: 'active' }],
    });
    platformApi.companySettings.mockResolvedValue({ snapshot: { settings: {} } });
  });

  it('连续同步双击「确认开通」仅触发一次 create，且请求异常后锁无条件释放可重试成功', async () => {
    let rejectFirst!: (err: Error) => void;
    platformApi.create
      .mockImplementationOnce(() => new Promise((_res, rej) => { rejectFirst = rej; }))
      .mockResolvedValueOnce({
        company: { ...company, id: 'c2', name: '新星纺织', slug: 'newstar' },
        owner: { email: 'owner@newstar.invalid' },
        invitation: { status: 'sent', message: '邀请邮件已提交发送' },
      });

    await act(async () => {
      root.render(<MistRoot><ToastProvider><SaasAdminPage /></ToastProvider></MistRoot>);
    });
    await wait(() => expect(findButton('开通公司')).toBeTruthy());

    await act(async () => findButton('开通公司')!.click());
    await act(async () => {
      setInput('公司名称', '新星纺织');
      setInput('公司标识', 'newstar');
      setInput('公司管理员姓名', '林总');
      setInput('管理员登录邮箱', 'owner@newstar.invalid');
    });

    // 同一个渲染周期内连续两次同步触发点击（模拟连点尚未等 React 重绘 disabled）
    const confirmBtn = findButton('确认开通')!;
    await act(async () => {
      confirmBtn.click();
      confirmBtn.click();
    });
    expect(platformApi.create).toHaveBeenCalledTimes(1);

    // 首次失败后 busyRef 必须无条件释放，展示错误并允许再次点击重试成功
    await act(async () => {
      rejectFirst(new Error('网络波动'));
      await Promise.resolve();
    });
    await wait(() => expect(document.body.textContent).toContain('网络波动'));

    await act(async () => findButton('确认开通')!.click());
    await wait(() => expect(platformApi.create).toHaveBeenCalledTimes(2));
    await wait(() => expect(document.body.textContent).toContain('邀请邮件已提交发送'));
  });

  it('连续同步双击公司状态变更「确认」仅触发一次 update，且切换会话期间在途请求结束后不发生 busyRef 永久死锁', async () => {
    let resolveFirst!: (val: any) => void;
    platformApi.update
      .mockImplementationOnce(() => new Promise(res => { resolveFirst = res; }))
      .mockResolvedValueOnce({ ok: true });

    await act(async () => {
      root.render(<MistRoot><ToastProvider><SaasAdminPage /></ToastProvider></MistRoot>);
    });
    await wait(() => expect(findButton('管理')).toBeTruthy());

    await act(async () => findButton('管理')!.click());
    await act(async () => setSelect('服务状态', 'suspended'));
    await act(async () => findButton('保存服务设置')!.click());
    await wait(() => expect(document.body.textContent).toContain('该公司的现有访问将立即失效'));

    // 同帧同步连点「确认」
    const confirmBtn = findButton('确认')!;
    await act(async () => {
      confirmBtn.click();
      confirmBtn.click();
    });
    expect(platformApi.update).toHaveBeenCalledTimes(1);

    // 模拟在途期间会话切换（identity.current !== key），再让旧请求完成
    authState.sessionKey = 'sess-2';
    await act(async () => {
      root.render(<MistRoot><ToastProvider><SaasAdminPage /></ToastProvider></MistRoot>);
    });
    await act(async () => {
      resolveFirst({ ok: true });
      await Promise.resolve();
    });

    // 会话切换后 busyRef 已无条件释放，新会话仍可正常打开并提交修改
    await wait(() => expect(findButton('管理')).toBeTruthy());
    await act(async () => findButton('管理')!.click());
    await act(async () => setSelect('服务状态', 'closed'));
    await act(async () => findButton('保存服务设置')!.click());
    await wait(() => expect(findButton('确认')).toBeTruthy());
    await act(async () => findButton('确认')!.click());
    await wait(() => expect(platformApi.update).toHaveBeenCalledTimes(2));
  });
});
