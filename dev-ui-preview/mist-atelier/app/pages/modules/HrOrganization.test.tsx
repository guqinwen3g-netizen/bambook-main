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
  retireDepartment: vi.fn(),
  createTeam: vi.fn(),
  updateTeam: vi.fn(),
  dissolveTeam: vi.fn(),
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
      retireDepartment: (...args: unknown[]) => mocks.retireDepartment(...args),
      createTeam: (...args: unknown[]) => mocks.createTeam(...args),
      updateTeam: (...args: unknown[]) => mocks.updateTeam(...args),
      dissolveTeam: (...args: unknown[]) => mocks.dissolveTeam(...args),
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
  mocks.retireDepartment.mockResolvedValue({ ok: true });
  mocks.createTeam.mockResolvedValue({ ok: true });
  mocks.updateTeam.mockResolvedValue({ ok: true });
  mocks.dissolveTeam.mockResolvedValue({ ok: true });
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
    mocks.teams.mockResolvedValue({ teams: [{ ...baseTeams[0], updatedAt: '2026-10-01T00:00:00.000Z' }] });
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

  it('W107: paginates departments and people tables at 20 rows with full-list sort, resets on filter change, keeps page on drawer open, and clamps 22->20->21 to 1/2', async () => {
    const depts42 = Array.from({ length: 42 }, (_, i) => ({
      id: `dept-${String(i + 1).padStart(3, '0')}`,
      name: i === 41 ? 'ZZZ-末部门' : `部门-${String(i + 1).padStart(3, '0')}`,
      parentId: 'root',
      headId: null,
      businessAttributes: ['fabric_business'],
      updatedAt: '2026-12-01T00:00:00Z',
    }));
    const deptList = (items: typeof depts42) => [
      { id: 'root', name: 'Company Root', parentId: null, updatedAt: '2026-12-01T00:00:00Z' },
      ...items,
    ];
    const people42 = Array.from({ length: 42 }, (_, i) => ({
      id: `p-${String(i + 1).padStart(3, '0')}`,
      displayName: i === 21 ? 'ZZZ-末员工' : `员工-${String(i + 1).padStart(3, '0')}`,
      email: `p${i + 1}@example.test`,
      status: 'active',
      roles: ['Sales'],
      departmentId: i < 22 ? 'dept-001' : 'dept-002',
      department: i < 22 ? '部门-001' : '部门-002',
      lastLoginAt: null,
    }));
    const employees42 = people42.map((p, i) => ({
      userId: p.id,
      displayName: p.displayName,
      employeeNo: `E-${i + 1}`,
      employmentStatus: i === 21 ? 'Probation' : 'Regular',
    }));
    const rowsOf = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('[role="row"]')].slice(1);
    const refreshBtn = () => getByRole(host, 'button', { name: '重新读取' });

    // Departments tab: 42 -> 1/3 -> 3/3 -> sort desc puts ZZZ-末部门 on page 1 -> row click keeps page -> clamp 20->21 to 1/2
    mocks.personnel.mockResolvedValueOnce({ departments: deptList(depts42), personnel: people42, jobs: [], positionNames: {} });
    mocks.teams.mockResolvedValue({ teams: [] });
    mocks.employees.mockResolvedValue({ employees: employees42 });
    await mount('org');
    const deptTable = () => getByRole(host, 'table', { name: '部门' });
    expect(rowsOf(deptTable())).toHaveLength(20);
    expect(deptTable().textContent).toContain('1 / 3');
    expect(deptTable().textContent).not.toContain('ZZZ-末部门');
    await act(async () => getByRole(deptTable(), 'button', { name: '下一页' }).click());
    await act(async () => getByRole(deptTable(), 'button', { name: '下一页' }).click());
    expect(rowsOf(deptTable())).toHaveLength(2);
    expect(deptTable().textContent).toContain('3 / 3');
    expect(deptTable().textContent).toContain('ZZZ-末部门');
    const deptHeader = getByRole(deptTable(), 'columnheader', { name: '部门' });
    await act(async () => deptHeader.click()); // asc
    await act(async () => deptHeader.click()); // desc
    expect(deptTable().textContent).toContain('1 / 3');
    expect(rowsOf(deptTable())[0].textContent).toContain('ZZZ-末部门');
    await act(async () => getByRole(deptTable(), 'button', { name: '下一页' }).click());
    expect(deptTable().textContent).toContain('2 / 3');
    await act(async () => rowsOf(deptTable())[0].click());
    expect(deptTable().textContent).toContain('2 / 3');

    mocks.personnel.mockResolvedValueOnce({ departments: deptList(depts42.slice(0, 20)), personnel: people42, jobs: [], positionNames: {} });
    await act(async () => { refreshBtn().click(); await new Promise(r => setTimeout(r, 0)); });
    expect(queryByRole(deptTable(), 'button', { name: '下一页' })).toBeNull();
    mocks.personnel.mockResolvedValueOnce({ departments: deptList(depts42.slice(0, 21)), personnel: people42, jobs: [], positionNames: {} });
    await act(async () => { refreshBtn().click(); await new Promise(r => setTimeout(r, 0)); });
    expect(rowsOf(deptTable())).toHaveLength(20);
    expect(deptTable().textContent).toContain('1 / 2');

    // People tab: 42 -> 1/3 -> 3/3 -> filter dept-001 (22) resets to 1/2 -> sort by name & employment -> drawer keeps page -> clamp 20->21 to 1/2
    await act(async () => { root!.unmount(); });
    mocks.personnel.mockResolvedValueOnce({ departments: deptList(depts42.slice(0, 2)), personnel: people42, jobs: [], positionNames: {} });
    mocks.employees.mockResolvedValue({ employees: employees42 });
    await mount('people');
    const peopleTable = () => getByRole(host, 'table', { name: '全部人员' });
    expect(rowsOf(peopleTable())).toHaveLength(20);
    expect(peopleTable().textContent).toContain('1 / 3');
    await act(async () => getByRole(peopleTable(), 'button', { name: '下一页' }).click());
    await act(async () => getByRole(peopleTable(), 'button', { name: '下一页' }).click());
    expect(rowsOf(peopleTable())).toHaveLength(2);
    expect(peopleTable().textContent).toContain('3 / 3');

    await setControlValue(findFieldControl('部门'), 'dept-001');
    expect(rowsOf(peopleTable())).toHaveLength(20);
    expect(peopleTable().textContent).toContain('1 / 2');
    expect(peopleTable().textContent).not.toContain('ZZZ-末员工');

    // Sort by employment (Probation sorts before Regular alphabetically across full 22 rows -> brings ZZZ-末员工 to page 1!)
    await act(async () => getByRole(peopleTable(), 'button', { name: '下一页' }).click());
    expect(peopleTable().textContent).toContain('2 / 2');
    const empHeader = getByRole(peopleTable(), 'columnheader', { name: /在职/ });
    await act(async () => empHeader.click());
    expect(peopleTable().textContent).toContain('1 / 2');
    expect(rowsOf(peopleTable())[0].textContent).toContain('ZZZ-末员工');

    // Go to 2/2, click row to open Drawer -> stays on 2/2
    await act(async () => getByRole(peopleTable(), 'button', { name: '下一页' }).click());
    expect(peopleTable().textContent).toContain('2 / 2');
    await act(async () => rowsOf(peopleTable())[0].click());
    expect(peopleTable().textContent).toContain('2 / 2');

    // Clamp 22 -> 20 -> 21 to 1/2 via refresh
    mocks.personnel.mockResolvedValueOnce({ departments: deptList(depts42.slice(0, 2)), personnel: [...people42.slice(0, 20), ...people42.slice(22)], jobs: [], positionNames: {} });
    await act(async () => { refreshBtn().click(); await new Promise(r => setTimeout(r, 0)); });
    expect(queryByRole(peopleTable(), 'button', { name: '下一页' })).toBeNull();
    mocks.personnel.mockResolvedValueOnce({ departments: deptList(depts42.slice(0, 2)), personnel: [...people42.slice(0, 21), ...people42.slice(22)], jobs: [], positionNames: {} });
    await act(async () => { refreshBtn().click(); await new Promise(r => setTimeout(r, 0)); });
    expect(rowsOf(peopleTable())).toHaveLength(20);
    expect(peopleTable().textContent).toContain('1 / 2');
  });

  it('W118: sets width and hideOnMobile on department/team/position columns and adapts list separator for en-US vs zh-CN', async () => {
    mocks.personnel.mockResolvedValue({
      departments: [
        { id: 'root', name: '公司', parentId: null, isRoot: true, businessAttributes: [] },
        { id: 'dept-1', name: '业务一部', parentId: 'root', isRoot: false, businessAttributes: [] },
      ],
      personnel: [
        { id: 'u-multi', displayName: '多岗员工', email: 'multi@example.com', departmentId: 'dept-1', department: '业务一部', roles: ['Sales', 'Merchandiser'], status: 'active' },
      ],
      jobs: [],
      positionNames: {},
    });
    mocks.teams.mockResolvedValue({
      teams: [
        { id: 't-1', name: 'Alpha Team', departmentId: 'dept-1', department: '业务一部', memberCount: 1, members: [{ id: 'm-1', userId: 'u-multi', leftAt: null }] },
        { id: 't-2', name: 'Beta Team', departmentId: 'dept-1', department: '业务一部', memberCount: 1, members: [{ id: 'm-2', userId: 'u-multi', leftAt: null }] },
      ],
    });
    mocks.employees.mockResolvedValue({ employees: [] });
    try {
      setInterfaceLanguage('zh-CN');
      await mount('people');
      const table = getByRole(host, 'table', { name: '全部人员' });
      expect(table.style.getPropertyValue('--mist-cols')).toBe('minmax(200px,2fr) minmax(112px,1fr) minmax(112px,1fr) minmax(120px,1.2fr) 90px 90px');
      const firstRow = table.querySelector('.mist-tr')!;
      const cells = [...firstRow.querySelectorAll('[role="cell"]')];
      // Department and position stay visible on mobile cards; only team is secondary/hideable
      expect(cells[1].hasAttribute('data-hide-sm')).toBe(false);
      expect(cells[2].hasAttribute('data-hide-sm')).toBe(true);
      expect(cells[3].hasAttribute('data-hide-sm')).toBe(false);
      expect(cells[4].hasAttribute('data-hide-sm')).toBe(false);
      expect(cells[5].hasAttribute('data-hide-sm')).toBe(false);
      expect(cells[2].textContent).toBe('Alpha Team、Beta Team');
      expect(cells[3].textContent).toBe('Sales、Merchandiser');

      await act(async () => {
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });
      const enRow = getByRole(host, 'table', { name: /All/i }).querySelector('.mist-tr')!;
      const enCells = [...enRow.querySelectorAll('[role="cell"]')];
      expect(enCells[2].textContent).toBe('Alpha Team, Beta Team');
      expect(enCells[3].textContent).toBe('Sales, Merchandiser');

      // Open person drawer and verify comma separator there too
      await act(async () => enRow.click());
      expect(document.body.textContent).toContain('Alpha Team, Beta Team');
      expect(document.body.textContent).toContain('Sales, Merchandiser');

      // Verify department drawer people list also uses ', ' in en-US
      await act(async () => { root!.unmount(); });
      root = createRoot(host);
      await mount('org');
      const deptRow = getByRole(host, 'table').querySelector('.mist-tr')!;
      await act(async () => deptRow.click());
      expect(document.body.textContent).toContain('Sales, Merchandiser');
      expect(document.body.textContent).toContain('Alpha Team, Beta Team');
      expect(document.body.textContent).not.toContain('Sales、Merchandiser');
      expect(document.body.textContent).not.toContain('Alpha Team、Beta Team');
    } finally {
      act(() => { setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W123-S14: guides user to reopen on 409 conflict while preserving draft, filters disabled and orphan accounts from expiring contracts, and translates status pills', async () => {
    mocks.employees.mockResolvedValueOnce({
      employees: [
        { userId: 'u1', employeeNo: 'EMP-001', displayName: 'Alice Lin', employmentStatus: 'Regular', contractEnd: '2026-12-25' },
        { userId: 'u2', employeeNo: 'EMP-002', displayName: 'Bob Chen', employmentStatus: 'Regular', contractEnd: '2026-12-24' },
        { userId: 'u-orphan', employeeNo: 'EMP-003', displayName: 'Orphan User', employmentStatus: 'Regular', contractEnd: '2026-12-23' },
      ],
    });
    try {
      await ensureEnglishCatalogue();
      await act(async () => setInterfaceLanguage('en-US'));
      await mount('people');
      expect(host.textContent).toContain('Employment contract expiring within 30 days · 1');
      const expiringBanner = host.querySelector('.mist-banner')!;
      expect(expiringBanner.textContent).toContain('Alice Lin');
      expect(expiringBanner.textContent).not.toContain('Bob Chen');
      expect(expiringBanner.textContent).not.toContain('Orphan User');
      expect(host.textContent).toContain('Regular');
      expect(host.textContent).toContain('Disabled');
      expect(host.textContent).not.toContain('已停用');
    } finally {
      await act(async () => { root!.unmount(); setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
    }

    const { OrganizationRequestError } = await import('../../runtime/organization');
    // Real server 409 message must stay intact (no "。；" collision) in zh-CN
    mocks.updateDepartment.mockRejectedValueOnce(new OrganizationRequestError('部门资料已更新，请重新打开后核对。', 409));
    await mount('org');
    const deptRow = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('Fabric Dept'))!;
    await act(async () => deptRow.click());
    await act(async () => getByRole(document.body, 'button', { name: '修改部门' }).click());
    await setControlValue(findFieldControl('部门名称'), 'Fabric Dept Draft');
    await act(async () => {
      getByRole(document.body, 'button', { name: '保存' }).click();
      await new Promise(r => setTimeout(r, 0));
    });
    expect(document.body.textContent).toContain('部门资料已更新，请重新打开后核对。');
    expect(document.body.textContent).not.toContain('。；');
    expect(document.body.textContent).not.toContain('资料已刷新，请关闭后重新打开。');
    expect((findFieldControl('部门名称') as HTMLInputElement).value).toBe('Fabric Dept Draft');

    // In en-US mode, the exact server 409 message translates cleanly via en-US-reviewed.ts:65
    try {
      await ensureEnglishCatalogue();
      await act(async () => setInterfaceLanguage('en-US'));
      expect(document.body.textContent).toContain('Department details have changed. Reopen the department and review them.');
    } finally {
      await act(async () => setInterfaceLanguage('zh-CN'));
      localStorage.removeItem('bambook.device.locale');
    }

    // Wave AB1 P1-7: stale 409 locks Save and lets user close cleanly without unsaved guard before reopening
    expect((getByRole(document.body, 'button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
    await act(async () => getByRole(document.body, 'button', { name: '修改部门' }).click());

    // Generic 409 without reopen hint renders a separate refresh notice banner without altering the error string
    mocks.updateDepartment.mockRejectedValueOnce(new OrganizationRequestError('版本冲突', 409));
    await act(async () => {
      getByRole(document.body, 'button', { name: '保存' }).click();
      await new Promise(r => setTimeout(r, 0));
    });
    expect(document.body.textContent).toContain('版本冲突');
    expect(document.body.textContent).toContain('资料已刷新，请关闭后重新打开。');
    expect(document.body.textContent).not.toContain('。；');
    expect((getByRole(document.body, 'button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('W142 Pack C: passes expectedUpdatedAt for team edit, dept retire, and team dissolve; handles 409 refresh recovery and old mocks without updatedAt', async () => {
    const { OrganizationRequestError } = await import('../../runtime/organization');
    const deptV1 = '2026-12-01T00:00:00.000Z';
    const deptV2 = '2026-12-02T00:00:00.000Z';
    const teamV1 = '2026-12-01T01:00:00.000Z';
    const teamV2 = '2026-12-02T01:00:00.000Z';

    mocks.personnel.mockResolvedValue({
      personnel: basePeople,
      departments: [
        { id: 'root', name: 'Company Root', parentId: null, updatedAt: deptV1 },
        { id: 'd1', name: 'Fabric Dept', parentId: 'root', headId: null, businessAttributes: ['fabric_business'], updatedAt: deptV1 },
      ],
      jobs: [],
      positionNames: {},
    });
    mocks.teams.mockResolvedValue({
      teams: [{ ...baseTeams[0], updatedAt: teamV1 }],
    });

    await mount('org');
    const deptRow = [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('Fabric Dept'))!;
    await act(async () => deptRow.click());

    // 1. Dept retire: version conflict disables confirm & refreshes, closing and reopening uses deptV2
    mocks.retireDepartment.mockRejectedValueOnce(new OrganizationRequestError('部门资料已更新，请重新打开后核对。', 409, 'ORG_VERSION_CONFLICT'));
    mocks.personnel.mockResolvedValueOnce({
      personnel: basePeople,
      departments: [
        { id: 'root', name: 'Company Root', parentId: null, updatedAt: deptV1 },
        { id: 'd1', name: 'Fabric Dept', parentId: 'root', headId: null, businessAttributes: ['fabric_business'], updatedAt: deptV2 },
      ],
      jobs: [],
      positionNames: {},
    });
    await act(async () => getByRole(document.body, 'button', { name: '裁撤部门' }).click());
    await act(async () => {
      getByRole(document.body, 'button', { name: '确认' }).click();
      await new Promise(r => setTimeout(r, 0));
    });
    expect(mocks.retireDepartment).toHaveBeenLastCalledWith('d1', undefined, deptV1);
    expect(document.body.textContent).toContain('部门资料已更新，请重新打开后核对。');
    expect((getByRole(document.body, 'button', { name: '确认' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());

    // Reopen retire dialog: sub-resource 409 (no version conflict code) keeps confirm enabled
    mocks.retireDepartment.mockRejectedValueOnce(new OrganizationRequestError('该部门有 1 个小组、0 名人员、0 个岗位，请选择承接部门。', 409));
    await act(async () => getByRole(document.body, 'button', { name: '裁撤部门' }).click());
    await act(async () => {
      getByRole(document.body, 'button', { name: '确认' }).click();
      await new Promise(r => setTimeout(r, 0));
    });
    expect(mocks.retireDepartment).toHaveBeenLastCalledWith('d1', undefined, deptV2);
    expect((getByRole(document.body, 'button', { name: '确认' }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());

    // 2. Team edit: passes originalUpdatedAt, 409 refreshes and releases unsaved guard so user can cancel & reopen
    const teamRow = [...document.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('Team Alpha'))!;
    await act(async () => teamRow.click());
    await act(async () => getByRole(document.body, 'button', { name: '修改小组' }).click());
    await setControlValue(findFieldControl('小组名称'), 'Team Alpha Draft');
    mocks.updateTeam.mockRejectedValueOnce(new OrganizationRequestError('小组资料已更新，请重新打开后核对。', 409, 'TEAM_VERSION_CONFLICT'));
    mocks.teams.mockResolvedValueOnce({
      teams: [{ ...baseTeams[0], updatedAt: teamV2 }],
    });
    await act(async () => {
      getByRole(document.body, 'button', { name: '保存' }).click();
      await new Promise(r => setTimeout(r, 0));
    });
    expect(mocks.updateTeam).toHaveBeenLastCalledWith('t1', { name: 'Team Alpha Draft', description: 'Initial note', expectedUpdatedAt: teamV1 });
    expect(document.body.textContent).toContain('小组资料已更新，请重新打开后核对。');
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 3. Team dissolve: passes teamV2, 409 refreshes & disables confirm, reopen uses fresh teamV3
    const teamV3 = '2026-12-03T01:00:00.000Z';
    mocks.dissolveTeam.mockRejectedValueOnce(new OrganizationRequestError('版本冲突', 409, 'TEAM_VERSION_CONFLICT'));
    mocks.teams.mockResolvedValueOnce({
      teams: [{ ...baseTeams[0], updatedAt: teamV3 }],
    });
    await act(async () => getByRole(document.body, 'button', { name: '解散小组' }).click());
    await act(async () => {
      getByRole(document.body, 'button', { name: '确认' }).click();
      await new Promise(r => setTimeout(r, 0));
    });
    expect(mocks.dissolveTeam).toHaveBeenLastCalledWith('t1', teamV2);
    expect(document.body.textContent).toContain('资料已刷新，请关闭后重新打开。');
    expect((getByRole(document.body, 'button', { name: '确认' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());

    mocks.dissolveTeam.mockResolvedValueOnce({ ok: true });
    await act(async () => getByRole(document.body, 'button', { name: '解散小组' }).click());
    await act(async () => {
      getByRole(document.body, 'button', { name: '确认' }).click();
      await new Promise(r => setTimeout(r, 0));
    });
    expect(mocks.dissolveTeam).toHaveBeenLastCalledWith('t1', teamV3);

    // 4. W162 P2-2: team without updatedAt rejects submission to prevent skipping optimistic concurrency check
    await act(async () => { root!.unmount(); });
    root = undefined;
    mocks.teams.mockResolvedValue({ teams: [{ ...baseTeams[0] }] });
    mocks.updateTeam.mockClear();
    await mount('org');
    await act(async () => [...host.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('Fabric Dept'))!.click());
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('Team Alpha'))!.click());
    await act(async () => getByRole(document.body, 'button', { name: '修改小组' }).click());
    await act(async () => {
      getByRole(document.body, 'button', { name: '保存' }).click();
      await new Promise(r => setTimeout(r, 0));
    });
    expect(mocks.updateTeam).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('小组资料不可用，请重新打开后核对。');
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());

    // 5. ORG_STATUS_CONFLICT disables confirm on retire; load() failure after conflict must NOT claim 资料已刷新
    mocks.retireDepartment.mockRejectedValueOnce(new OrganizationRequestError('部门状态已变更，请刷新后重试。', 409, 'ORG_STATUS_CONFLICT'));
    mocks.personnel.mockRejectedValueOnce(new Error('刷新失败'));
    await act(async () => getByRole(document.body, 'button', { name: '返回部门' }).click());
    await act(async () => getByRole(document.body, 'button', { name: '裁撤部门' }).click());
    await act(async () => {
      getByRole(document.body, 'button', { name: '确认' }).click();
      await new Promise(r => setTimeout(r, 0));
    });
    expect(document.body.textContent).not.toContain('资料已刷新，请关闭后重新打开。');
    expect(document.body.textContent).toContain('组织架构读取失败');
  });
});
