// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../../components/mist/pageNavigation';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { Nav } from '../../nav';
import { HrOrganization } from './HrOrganization';

const mocks = vi.hoisted(() => ({
  personnel: vi.fn(),
  teams: vi.fn(),
  employees: vi.fn(),
  profile: vi.fn(),
  employmentEvents: vi.fn(),
  memberCandidates: vi.fn(),
  createDepartment: vi.fn(),
  updateDepartment: vi.fn(),
  createTeam: vi.fn(),
  updateTeam: vi.fn(),
  go: vi.fn(),
}));

vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({
    sessionKey: 'hr-test',
    localMode: false,
    user: { id: 'owner-1', companyId: 'c1', displayName: 'Boss', roles: ['owner'], roleLabels: [] },
    hasPermission: () => true,
    hasRole: () => true,
    canAccessView: () => true,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

vi.mock('../../runtime/workspace', () => ({
  useMistWorkspace: () => ({
    state: { customers: [], orders: [], teamScopes: [], market: { suppliers: [] } },
    workspace: { id: 'w1', name: 'Workspace', access: { companyLibrary: true } },
  }),
}));

vi.mock('../../runtime/organization', async () => {
  const actual = await vi.importActual<any>('../../runtime/organization');
  return {
    ...actual,
    organizationApi: {
      ...actual.organizationApi,
      personnel: (...args: unknown[]) => mocks.personnel(...args),
      teams: (...args: unknown[]) => mocks.teams(...args),
      employees: (...args: unknown[]) => mocks.employees(...args),
      profile: (...args: unknown[]) => mocks.profile(...args),
      employmentEvents: (...args: unknown[]) => mocks.employmentEvents(...args),
      memberCandidates: (...args: unknown[]) => mocks.memberCandidates(...args),
      createDepartment: (...args: unknown[]) => mocks.createDepartment(...args),
      updateDepartment: (...args: unknown[]) => mocks.updateDepartment(...args),
      createTeam: (...args: unknown[]) => mocks.createTeam(...args),
      updateTeam: (...args: unknown[]) => mocks.updateTeam(...args),
    },
  };
});

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
let attemptNav: ((fn: () => void) => void) | undefined;

const baseDepartments = [
  { id: 'root', name: 'Company Root', parentId: null, updatedAt: '2026-12-01T00:00:00Z' },
  { id: 'd1', name: 'Fabric Dept', parentId: 'root', headId: null, businessAttributes: ['fabric_business'], updatedAt: '2026-12-01T00:00:00Z' },
];
const basePeople = [
  { id: 'u1', displayName: 'Alice Lin', email: 'alice@example.test', status: 'active', roles: ['Sales'], departmentId: 'd1', department: 'Fabric Dept', lastLoginAt: null },
  { id: 'u2', displayName: 'Bob Chen', email: 'bob@example.test', status: 'disabled', roles: [], departmentId: 'd1', department: 'Fabric Dept', lastLoginAt: null },
];
const baseTeams = [
  { id: 't1', name: 'Team Alpha', description: 'Initial note', leaderId: null, departmentId: 'd1', department: 'Fabric Dept', businessAttributes: ['fabric_business'], status: 'active', memberCount: 0, members: [] },
];

function Wrapper({ part }: { part: 'org' | 'people' }) {
  const controller = usePageNavigationController();
  attemptNav = controller.attempt;
  return (
    <PageNavigationGuardContext.Provider value={controller.register}>
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'hr', section: part }, go: mocks.go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() } as any}>
            <HrOrganization part={part} />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>
    </PageNavigationGuardContext.Provider>
  );
}

async function mount(part: 'org' | 'people') {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<Wrapper part={part} />); });
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
}

const findFieldControl = (labelText: string) => {
  const field = [...document.querySelectorAll('label.mist-field')].find(
    el => el.querySelector('.mist-field-label')?.textContent?.replace('*', '').trim() === labelText,
  );
  if (!field) throw new Error(`Field not found: ${labelText}`);
  return field.querySelector('input, select, textarea') as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
};

async function setControlValue(control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  const proto = control.tagName === 'SELECT'
    ? HTMLSelectElement.prototype
    : control.tagName === 'TEXTAREA'
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(control, value);
    control.dispatchEvent(new Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  attemptNav = undefined;
  setInterfaceLanguage('zh-CN');
  mocks.personnel.mockResolvedValue({ personnel: basePeople, departments: baseDepartments, jobs: [], positionNames: {} });
  mocks.teams.mockResolvedValue({ teams: baseTeams });
  mocks.employees.mockResolvedValue({ employees: [] });
  mocks.profile.mockResolvedValue(null);
  mocks.employmentEvents.mockResolvedValue({ events: [] });
  mocks.memberCandidates.mockResolvedValue({ users: [] });
  mocks.createDepartment.mockResolvedValue({ ok: true });
  mocks.updateDepartment.mockResolvedValue({ ok: true });
  mocks.createTeam.mockResolvedValue({ ok: true });
  mocks.updateTeam.mockResolvedValue({ ok: true });
});

afterEach(async () => {
  if (root) {
    await act(async () => { root!.unmount(); });
    root = undefined;
  }
  host?.remove();
  document.body.innerHTML = '';
  setInterfaceLanguage('zh-CN');
  localStorage.removeItem('bambook.device.locale');
});

describe('HrOrganization useUnsavedGuard (W30 P2-3b) & EN M4 polish', () => {
  it('guards department create/edit drawer across clean exit, revert-to-clean, dirty cancel/Esc/scrim/nav/beforeunload, failure restore, and success release', async () => {
    await mount('org');

    // 1. 新建部门干净态直接关闭：零误弹
    await act(async () => getByRole(host, 'button', { name: '新建部门' }).click());
    expect(getByRole(document.body, 'dialog', { name: '新建部门' })).toBeTruthy();
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '新建部门' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 2. 修改部门改后还原（含取消并重勾业务属性复选框）：零误弹
    const deptRow = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('Fabric Dept'))!;
    await act(async () => deptRow.click());
    await act(async () => getByRole(document.body, 'button', { name: '修改部门' }).click());
    await setControlValue(findFieldControl('部门名称'), 'Fabric Dept Updated');
    await setControlValue(findFieldControl('部门名称'), 'Fabric Dept');
    const fabricAttr = [...document.querySelectorAll('label.mist-check')].find(l => l.textContent?.trim() === '面料业务')!.querySelector('input')!;
    await act(async () => fabricAttr.click());
    await act(async () => fabricAttr.click());
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '修改部门' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 3. 脏态拦截取消、Esc、遮罩、站内导航与 beforeunload
    await act(async () => getByRole(document.body, 'button', { name: '修改部门' }).click());
    await setControlValue(findFieldControl('部门名称'), 'Fabric Dept V2');

    const unloadEvt = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unloadEvt);
    expect(unloadEvt.defaultPrevented).toBe(true);

    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    const cancelGuard = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(cancelGuard, 'button', { name: '继续编辑' }).click());
    expect(getByRole(document.body, 'dialog', { name: '修改部门' })).toBeTruthy();

    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    const escGuard = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(escGuard, 'button', { name: '继续编辑' }).click());

    await act(async () => (document.querySelector('.mist-scrim') as HTMLElement).click());
    const scrimGuard = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(scrimGuard, 'button', { name: '继续编辑' }).click());

    const navDone = vi.fn();
    await act(async () => attemptNav?.(navDone));
    expect(navDone).not.toHaveBeenCalled();
    const navGuard = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(navGuard, 'button', { name: '继续编辑' }).click());

    // 4. 普通保存失败 restore() 后仍受守卫保护
    mocks.updateDepartment.mockRejectedValueOnce(new Error('部门名称已存在'));
    await act(async () => getByRole(document.body, 'button', { name: '保存' }).click());
    expect(document.body.textContent).toContain('部门名称已存在');
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    const failGuard = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(failGuard, 'button', { name: '继续编辑' }).click());

    // 5. 保存成功 release() 直接关闭且零误弹
    mocks.updateDepartment.mockResolvedValueOnce({ ok: true });
    await act(async () => getByRole(document.body, 'button', { name: '保存' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '修改部门' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  });

  it('guards team create/edit drawer across clean exit, revert-to-clean, dirty block, failure restore, and success release', async () => {
    await mount('org');
    const deptRow = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('Fabric Dept'))!;
    await act(async () => deptRow.click());
    const teamRow = [...document.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('Team Alpha'))!;
    await act(async () => teamRow.click());

    // 1. 干净态退出零误弹
    await act(async () => getByRole(document.body, 'button', { name: '修改小组' }).click());
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '修改小组' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 2. 改后还原零误弹
    await act(async () => getByRole(document.body, 'button', { name: '修改小组' }).click());
    await setControlValue(findFieldControl('说明'), 'Updated note');
    await setControlValue(findFieldControl('说明'), 'Initial note');
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 3. 脏态拦截取消 + 失败 restore + 成功 release
    await act(async () => getByRole(document.body, 'button', { name: '修改小组' }).click());
    await setControlValue(findFieldControl('小组名称'), 'Team Beta');
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    const guardDialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(guardDialog, 'button', { name: '继续编辑' }).click());

    mocks.updateTeam.mockRejectedValueOnce(new Error('小组名称已存在'));
    await act(async () => getByRole(document.body, 'button', { name: '保存' }).click());
    expect(document.body.textContent).toContain('小组名称已存在');
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    const failGuard = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(failGuard, 'button', { name: '继续编辑' }).click());

    mocks.updateTeam.mockResolvedValueOnce({ ok: true });
    await act(async () => getByRole(document.body, 'button', { name: '保存' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '修改小组' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  });

  it('W30 M4: translates 未入组 and ACCOUNT_STATUS labels in person and department drawers and reacts to live language switching', async () => {
    await mount('people');

    // 先在中文态打开未入组、已启用员工抽屉
    const aliceRow = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('Alice Lin'))!;
    await act(async () => aliceRow.click());
    const drawerZh = getByRole(document.body, 'dialog', { name: 'Alice Lin' });
    expect(drawerZh.textContent).toContain('未入组');
    expect(drawerZh.textContent).toContain('已启用');

    // 实时切换至 en-US：useInterfaceLanguage 驱动立即重绘，抽屉顶部 KeyValue 无未入组/已启用中文残留
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    const drawerEn = getByRole(document.body, 'dialog', { name: 'Alice Lin' });
    expect(drawerEn.textContent).not.toContain('未入组');
    expect(drawerEn.textContent).not.toContain('已启用');
    expect(drawerEn.textContent).toContain('Active');
    expect(drawerEn.textContent).not.toMatch(/[\u4e00-\u9fff]/);

    // 同步核验部门抽屉人员行（L219）在 en-US 下无 未入组 / 已停用 中文残留
    await act(async () => { root!.unmount(); });
    root = createRoot(host);
    await act(async () => { root!.render(<Wrapper part="org" />); });
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    const deptRow = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('Fabric Dept'))!;
    await act(async () => deptRow.click());
    const deptDrawerEn = getByRole(document.body, 'dialog', { name: 'Fabric Dept' });
    expect(deptDrawerEn.textContent).not.toContain('未入组');
    expect(deptDrawerEn.textContent).not.toContain('已停用');
    expect(deptDrawerEn.textContent).toContain('Disabled');
    expect(deptDrawerEn.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('W82-Fix-C: keeps department submit lock held during 409 refresh until finally releases it', async () => {
    await mount('org');
    const deptRow = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('Fabric Dept'))!;
    await act(async () => deptRow.click());
    await act(async () => getByRole(document.body, 'button', { name: '修改部门' }).click());
    await setControlValue(findFieldControl('部门名称'), 'Fabric Dept Updated');

    const { OrganizationRequestError } = await import('../../runtime/organization');
    let finishRefresh!: () => void;
    const refreshDeferred = new Promise<void>(resolve => { finishRefresh = resolve; });
    mocks.updateDepartment.mockRejectedValueOnce(new OrganizationRequestError('版本冲突', 409));
    mocks.personnel.mockImplementationOnce(async () => {
      await refreshDeferred;
      return { personnel: basePeople, departments: baseDepartments, jobs: [], positionNames: {} };
    });

    await act(async () => {
      getByRole(document.body, 'button', { name: '保存' }).click();
      await new Promise(r => setTimeout(r, 0));
    });
    // 409 后的刷新尚未结束，提交锁不应提前释放，再次点击保存不应重复发起请求
    expect(mocks.updateDepartment).toHaveBeenCalledTimes(1);
    await act(async () => {
      getByRole(document.body, 'button', { name: '保存' }).click();
      await new Promise(r => setTimeout(r, 0));
    });
    expect(mocks.updateDepartment).toHaveBeenCalledTimes(1);

    await act(async () => {
      finishRefresh();
      await new Promise(r => setTimeout(r, 0));
    });
    expect(document.body.textContent).toContain('版本冲突');
  });

  it('W93 S10: masks missing team member userId as 已移除成员 and translates expiring banner via ui tag', async () => {
    mocks.teams.mockResolvedValueOnce({
      teams: [{
        ...baseTeams[0],
        memberCount: 1,
        members: [{ id: 'tm-1', userId: 'ghost-uid-999', role: 'member', leftAt: null }],
      }],
    });
    mocks.employees.mockResolvedValueOnce({
      employees: [{
        userId: 'u1',
        employeeNo: 'EMP-001',
        displayName: 'Alice Lin',
        employmentStatus: 'Regular',
        contractEnd: '2026-12-25',
      }],
    });

    await mount('org');
    const deptRow = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('Fabric Dept'))!;
    await act(async () => deptRow.click());
    const teamRow = [...document.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('Team Alpha'))!;
    await act(async () => teamRow.click());

    const teamDrawer = getByRole(document.body, 'dialog', { name: 'Team Alpha' });
    expect(teamDrawer.textContent).toContain('已移除成员');
    expect(teamDrawer.textContent).not.toContain('ghost-uid-999');

    await act(async () => getByRole(teamDrawer, 'button', { name: '移出' }).click());
    const removeDialog = getByRole(document.body, 'dialog', { name: /移出小组/ });
    expect(removeDialog.textContent).toContain('已移除成员');
    expect(removeDialog.textContent).not.toContain('ghost-uid-999');

    // Verify en-US expiring banner uses ui template tag and keeps business data intact
    await act(async () => { root!.unmount(); });
    mocks.employees.mockResolvedValueOnce({
      employees: [{
        userId: 'u1',
        employeeNo: 'EMP-001',
        displayName: 'Alice Lin',
        employmentStatus: 'Regular',
        contractEnd: '2026-12-25',
      }],
    });
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    await mount('people');
    expect(host.textContent).toContain('Employment contract expiring within 30 days · 1');
    expect(host.textContent).not.toContain('劳动合同 30 天内到期');
  });

  it('wraps entity names and email in Drawer title/sub so uiText does not translate business values in en-US', async () => {
    mocks.personnel.mockResolvedValue({
      departments: [
        { id: 'root', name: 'Company Root', parentId: null, updatedAt: '2026-12-01T00:00:00Z' },
        { id: 'd1', name: '财务', parentId: 'root', headId: null, businessAttributes: ['fabric_business'], updatedAt: '2026-12-01T00:00:00Z' },
      ],
      personnel: [
        { id: 'u1', displayName: '取消', email: '财务', status: 'active', roles: ['Sales'], departmentId: 'd1', department: '财务', lastLoginAt: null },
      ],
      jobs: [],
      positionNames: {},
    });
    mocks.teams.mockResolvedValue({
      teams: [
        { id: 't1', name: '保存', description: '', leaderId: null, departmentId: 'd1', department: '财务', businessAttributes: ['fabric_business'], status: 'active', memberCount: 0, members: [] },
      ],
    });
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    await mount('org');
    const deptRow = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('财务'))!;
    await act(async () => deptRow.click());
    expect(getByRole(document.body, 'dialog', { name: '财务' })).toBeTruthy();

    const teamRow = [...document.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('保存'))!;
    await act(async () => teamRow.click());
    const teamDrawer = getByRole(document.body, 'dialog', { name: '保存' });
    expect(teamDrawer.querySelector('.mist-drawer-h small')?.textContent).toBe('Team · 财务');

    await act(async () => { root!.unmount(); });
    await mount('people');
    const personRow = host.querySelectorAll<HTMLElement>('[role="row"][tabindex]')[0]!;
    expect(personRow).toBeTruthy();
    await act(async () => personRow.click());
    const personDrawer = getByRole(document.body, 'dialog', { name: '取消' });
    expect(personDrawer.querySelector('.mist-drawer-h small')?.textContent).toBe('财务');
  });
});
