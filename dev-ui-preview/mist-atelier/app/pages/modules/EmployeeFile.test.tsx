// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../../components/mist/pageNavigation';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { Nav } from '../../nav';
import type { EmployeeProfile, EmploymentEvent } from '../../runtime/organization';

const mocks = vi.hoisted(() => ({
  companyId: '' as string,
  profile: vi.fn(),
  employmentEvents: vi.fn(),
  recordEvent: vi.fn(),
  saveProfile: vi.fn(),
}));

vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({
    user: { id: 'hr-1', displayName: 'HR Admin', companyId: mocks.companyId || undefined },
    hasPermission: () => true,
    hasRole: () => false,
    canAccessView: () => true,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

vi.mock('../../runtime/organization', async () => {
  const actual = await vi.importActual<any>('../../runtime/organization');
  return {
    ...actual,
    organizationApi: {
      ...actual.organizationApi,
      profile: (...args: unknown[]) => mocks.profile(...args),
      employmentEvents: (...args: unknown[]) => mocks.employmentEvents(...args),
      recordEvent: (...args: unknown[]) => mocks.recordEvent(...args),
      saveProfile: (...args: unknown[]) => mocks.saveProfile(...args),
    },
  };
});

import { EmployeeFile } from './EmployeeFile';

let host: HTMLDivElement;
let root: Root | undefined;
let attemptNav: ((fn: () => void) => void) | undefined;

const person = { id: 'u-emp', displayName: 'Alice Lin', departmentId: 'dept-1', roleIds: ['role-1'], roles: ['Sales'] };
const departments = [{ id: 'dept-1', name: 'Fabric Dept', parentId: 'root' }];
const jobs = [{ id: 'role-1', name: 'Sales' }, { id: 'role-2', name: 'Lead' }];

function Wrapper({ children }: { children: React.ReactNode }) {
  const controller = usePageNavigationController();
  attemptNav = controller.attempt;
  return (
    <PageNavigationGuardContext.Provider value={controller.register}>
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'hr' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            {children}
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>
    </PageNavigationGuardContext.Provider>
  );
}

async function mount() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <Wrapper>
        <EmployeeFile person={person} departments={departments} jobs={jobs} positionNames={{ 'role-1': 'Sales' }} nameOf={() => 'HR Admin'} />
      </Wrapper>,
    );
  });
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
}

function findFieldControl(label: string): HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement {
  const field = [...document.querySelectorAll('label.mist-field')].find(el => el.querySelector('.mist-field-label')?.textContent?.replace('*', '').trim() === label);
  const ctrl = field?.querySelector('input,select,textarea') as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null;
  expect(ctrl, `field ${label}`).toBeTruthy();
  return ctrl!;
}

async function setControlValue(ctrl: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  const proto = ctrl.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : ctrl.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(ctrl, value);
    ctrl.dispatchEvent(new Event('input', { bubbles: true }));
    ctrl.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.companyId = '';
  mocks.profile.mockReset();
  mocks.employmentEvents.mockReset();
  mocks.recordEvent.mockReset();
  mocks.saveProfile.mockReset();
  attemptNav = undefined;
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  act(() => { setInterfaceLanguage('zh-CN'); });
  localStorage.removeItem('bambook.device.locale');
});

describe('EmployeeFile double-submit lock, useUnsavedGuard & EN i18n (W29 P1-6b/c)', () => {
  it('prevents concurrent double-submit from writing duplicate Onboard/Regularize events', async () => {
    mocks.profile.mockResolvedValue(null);
    mocks.employmentEvents.mockResolvedValue({ events: [] });
    let resolveOnboard!: () => void;
    const onboardPending = new Promise<void>(r => { resolveOnboard = r; });
    mocks.recordEvent.mockImplementationOnce(() => onboardPending).mockResolvedValue({ ok: true });
    mocks.saveProfile.mockResolvedValue({
      profile: {
        userId: 'u-emp', employeeNo: 'E-100', displayName: 'Alice Lin', positionId: 'role-1', position: 'Sales',
        hireDate: '2026-01-10', regularDate: '2026-04-10', contractType: 'FixedTerm', contractEnd: null,
        employmentStatus: 'Regular', phone: null, emergencyContact: null, workLocation: null, notes: null,
      } satisfies EmployeeProfile,
    });

    await mount();
    await act(async () => getByRole(host, 'button', { name: '建立员工档案' }).click());
    await setControlValue(findFieldControl('入职日期'), '2026-01-10');
    await setControlValue(findFieldControl('转正日期'), '2026-04-10');

    const saveBtn = getByRole(document.body, 'button', { name: '保存' }) as HTMLButtonElement;
    // 同 tick 连续双击「保存」
    await act(async () => {
      saveBtn.click();
      saveBtn.click();
    });
    expect(mocks.recordEvent).toHaveBeenCalledTimes(1);
    expect(mocks.recordEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'Onboard' }));

    await act(async () => {
      resolveOnboard();
      await new Promise(r => setTimeout(r, 0));
    });
    // 严格只有 1×入职 + 1×转正 + 1×保存档案，绝不重复写库
    expect(mocks.recordEvent).toHaveBeenCalledTimes(2);
    expect(mocks.recordEvent.mock.calls.map(c => (c[0] as any).type)).toEqual(['Onboard', 'Regularize']);
    expect(mocks.saveProfile).toHaveBeenCalledTimes(1);
  });

  it('guards the 19-field drawer with useUnsavedGuard across clean, revert, dirty, failure restore and success release', async () => {
    const existing: EmployeeProfile = {
      userId: 'u-emp', employeeNo: 'E-001', displayName: 'Alice Lin', positionId: 'role-1', position: 'Sales',
      hireDate: '2025-01-01', regularDate: '2025-04-01', contractType: 'FixedTerm', contractEnd: '2028-01-01',
      employmentStatus: 'Regular', phone: '13800001111', emergencyContact: '', workLocation: 'Shanghai', notes: '',
    };
    mocks.profile.mockResolvedValue(existing);
    mocks.employmentEvents.mockResolvedValue({ events: [] });
    await mount();

    // 1. 干净态直接关闭，零误弹
    await act(async () => getByRole(host, 'button', { name: '修改员工档案' }).click());
    expect(getByRole(document.body, 'dialog', { name: '修改员工档案' })).toBeTruthy();
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '修改员工档案' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 2. 改后再还原回原值，零误弹
    await act(async () => getByRole(host, 'button', { name: '修改员工档案' }).click());
    await setControlValue(findFieldControl('联系电话'), '13900009999');
    await setControlValue(findFieldControl('联系电话'), '13800001111');
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '修改员工档案' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 3. 脏态拦截取消、切页与 beforeunload；保存失败 restore 后仍拦截；保存成功 release 直接关闭
    await act(async () => getByRole(host, 'button', { name: '修改员工档案' }).click());
    await setControlValue(findFieldControl('联系电话'), '13988887777');

    const unloadEvt = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unloadEvt);
    expect(unloadEvt.defaultPrevented).toBe(true);

    const navDone = vi.fn();
    await act(async () => attemptNav?.(navDone));
    expect(navDone).not.toHaveBeenCalled();
    const confirmNav = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(confirmNav, 'button', { name: '继续编辑' }).click());

    mocks.saveProfile.mockRejectedValueOnce(new Error('服务暂时繁忙'));
    await act(async () => getByRole(document.body, 'button', { name: '保存' }).click());
    expect(document.body.textContent).toContain('服务暂时繁忙');

    // 失败 restore() 后点取消仍受守卫保护
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    const confirmAfterFail = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(confirmAfterFail, 'button', { name: '继续编辑' }).click());
    expect(getByRole(document.body, 'dialog', { name: '修改员工档案' })).toBeTruthy();

    // 保存成功 release() 自动关闭且零误弹
    mocks.saveProfile.mockResolvedValueOnce({ profile: { ...existing, phone: '13988887777' } });
    await act(async () => getByRole(document.body, 'button', { name: '保存' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '修改员工档案' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  });

  it('renders EMPLOYMENT_STATUS, CONTRACT_TYPES, eventLabel, formError, event options and 未填写 in en-US with zero CJK leaks', async () => {
    const existing: EmployeeProfile = {
      userId: 'u-emp', employeeNo: 'E-002', displayName: 'Alice Lin', positionId: 'role-1', position: 'Sales',
      hireDate: '2025-01-01', regularDate: '2025-04-01', contractType: 'FixedTerm', contractEnd: '2028-01-01',
      employmentStatus: 'Regular', phone: '13800001111', emergencyContact: null, workLocation: 'Shanghai', notes: null,
    };
    const events: EmploymentEvent[] = [
      { id: 'ev-1', userId: 'u-emp', type: 'Onboard', effectiveDate: '2025-01-01', fromStatus: null, toStatus: 'Probation', fromDeptId: null, toDeptId: null, fromPositionId: null, toPositionId: null, reason: null, operatorId: 'hr-1', createdAt: '' },
      { id: 'ev-2', userId: 'u-emp', type: 'Regularize', effectiveDate: '2025-04-01', fromStatus: 'Probation', toStatus: 'Regular', fromDeptId: null, toDeptId: null, fromPositionId: null, toPositionId: null, reason: null, operatorId: 'hr-1', createdAt: '' },
    ];
    mocks.profile.mockResolvedValue(existing);
    mocks.employmentEvents.mockResolvedValue({ events });

    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    await mount();

    expect(host.textContent).toContain('Regular');
    expect(host.textContent).toContain('Fixed-term');
    expect(host.textContent).toContain('Onboarding');
    expect(host.textContent).toContain('Confirmation');
    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/);

    // 档案抽屉合同类型下拉含 Not Filled 与全部英文选项
    await act(async () => getByRole(host, 'button', { name: 'Edit Employee Profile' }).click());
    const contractSelect = document.body.querySelector('select[aria-label="Contract Type"]') as HTMLSelectElement;
    expect([...contractSelect.options].map(o => o.textContent)).toEqual(['Not Filled', 'Fixed-term', 'Open-ended', 'Part-time', 'Internship']);
    await act(async () => getByRole(document.body, 'button', { name: 'Cancel' }).click());

    // 在职变动抽屉：当前状态、变动类型下拉、确认按钮与校验报错全英文零中文
    await act(async () => getByRole(host, 'button', { name: 'Handle Job Changes' }).click());
    const drawer = getByRole(document.body, 'dialog', { name: 'Handle Job Changes' });
    const typeSelect = drawer.querySelector('select') as HTMLSelectElement;
    expect([...typeSelect.options].map(o => o.textContent)).toEqual(['Transfer', 'Promotion', 'Suspended', 'Resignation', 'Termination']);
    expect(drawer.textContent).toContain('Confirm Transfer');
    // 不改岗位与部门直接提交 -> 英文校验错误
    await act(async () => getByRole(drawer, 'button', { name: 'Confirm Transfer' }).click());
    expect(drawer.textContent).toContain('Select a new role or department');
    expect(drawer.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('W46 Track A: allows company top-level (toDeptId=null) for top-level roles while requiring a sub-department for business roles', async () => {
    const existing: EmployeeProfile = {
      userId: 'u-emp', employeeNo: 'E-003', displayName: 'Alice Lin', positionId: 'role-sales@c1', position: '业务员',
      hireDate: '2025-01-01', regularDate: '2025-04-01', contractType: 'FixedTerm', contractEnd: '2028-01-01',
      employmentStatus: 'Regular', phone: null, emergencyContact: null, workLocation: null, notes: null,
    };
    mocks.profile.mockResolvedValue(existing);
    mocks.employmentEvents.mockResolvedValue({ events: [] });
    mocks.recordEvent.mockResolvedValue({ event: { id: 'ev-top' }, jobChanged: true });

    const topJobs = [
      { id: 'role-sales@c1', name: '业务员' },
      { id: 'role-finance@c1', name: '财务' },
      { id: 'role-super-admin@c1', name: '总经理' },
    ];
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <Wrapper>
          <EmployeeFile
            person={{ id: 'u-emp', displayName: 'Alice Lin', departmentId: 'dept-1', roleIds: ['role-sales@c1'], roles: ['业务员'] }}
            departments={departments}
            jobs={topJobs}
            positionNames={{ 'role-sales@c1': '业务员', 'role-finance@c1': '财务', 'role-super-admin@c1': '总经理' }}
            nameOf={() => 'HR Admin'}
          />
        </Wrapper>,
      );
    });
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });

    await act(async () => getByRole(host, 'button', { name: '办理在职变动' }).click());
    const roleSelect = document.body.querySelector('select[aria-label="新岗位"]') as HTMLSelectElement;
    const deptSelect = document.body.querySelector('select[aria-label="调入部门"]') as HTMLSelectElement;

    // 业务岗位不含“公司顶层（不限业务部门）”选项
    expect([...deptSelect.options].some(o => o.textContent?.includes('公司顶层'))).toBe(false);

    // 切换为公司级/共享职能岗位后，出现“公司顶层（不限业务部门）”选项
    await setControlValue(roleSelect, 'role-finance@c1');
    expect([...deptSelect.options].some(o => o.value === '' && o.textContent === '公司顶层（不限业务部门）')).toBe(true);

    // 选为公司顶层并提交 -> 提示跨部门迁移且下发 toDeptId: null
    await setControlValue(deptSelect, '');
    expect(document.body.textContent).toContain('公司顶层');
    await act(async () => getByRole(document.body, 'button', { name: '确认调岗' }).click());
    expect(mocks.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'Transfer',
      toRoleId: 'role-finance@c1',
      toDeptId: null,
    }));

    // 若员工原本在顶层（departmentId: null），切回业务岗且不选部门会被前端拦截
    await act(async () => root!.unmount());
    mocks.recordEvent.mockReset();
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <Wrapper>
          <EmployeeFile
            person={{ id: 'u-emp', displayName: 'Alice Lin', departmentId: null, roleIds: ['role-finance@c1'], roles: ['财务'] }}
            departments={departments}
            jobs={topJobs}
            positionNames={{ 'role-sales@c1': '业务员', 'role-finance@c1': '财务' }}
            nameOf={() => 'HR Admin'}
          />
        </Wrapper>,
      );
    });
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });

    await act(async () => getByRole(host, 'button', { name: '办理在职变动' }).click());
    const roleSelect2 = document.body.querySelector('select[aria-label="新岗位"]') as HTMLSelectElement;
    await setControlValue(roleSelect2, 'role-sales@c1');
    await act(async () => getByRole(document.body, 'button', { name: '确认调岗' }).click());
    expect(document.body.textContent).toContain('请选择岗位和任职部门');
    expect(mocks.recordEvent).not.toHaveBeenCalled();
  });

  it('W82-Fix-C: ignores stale profile save resolution after switching to another employee', async () => {
    const existing: EmployeeProfile = {
      userId: 'u-emp', employeeNo: 'E-010', displayName: 'Alice Lin', positionId: 'role-1', position: 'Sales',
      hireDate: '2025-01-01', regularDate: '2025-04-01', contractType: 'FixedTerm', contractEnd: '2028-01-01',
      employmentStatus: 'Regular', phone: '13800001111', emergencyContact: null, workLocation: 'Shanghai', notes: null,
    };
    const other: EmployeeProfile = { ...existing, userId: 'u-other', employeeNo: 'E-011', displayName: 'Bob Chen', phone: '13900002222' };
    mocks.profile.mockImplementation(async (id: string) => (id === 'u-emp' ? existing : other));
    mocks.employmentEvents.mockResolvedValue({ events: [] });
    let resolveSave!: (val: { profile: EmployeeProfile }) => void;
    mocks.saveProfile.mockImplementationOnce(() => new Promise(resolve => { resolveSave = resolve; }));
    const onChanged = vi.fn();

    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <Wrapper>
          <EmployeeFile
            person={{ id: 'u-emp', displayName: 'Alice Lin', departmentId: 'dept-1', roleIds: ['role-1'], roles: ['Sales'] }}
            departments={departments}
            jobs={jobs}
            positionNames={{ 'role-1': 'Sales' }}
            nameOf={() => 'HR Admin'}
            onChanged={onChanged}
          />
        </Wrapper>,
      );
    });
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });

    await act(async () => getByRole(host, 'button', { name: '修改员工档案' }).click());
    await setControlValue(findFieldControl('联系电话'), '13899990000');
    await act(async () => { getByRole(document.body, 'button', { name: '保存' }).click(); });

    // 切换员工
    await act(async () => {
      root!.render(
        <Wrapper>
          <EmployeeFile
            person={{ id: 'u-other', displayName: 'Bob Chen', departmentId: 'dept-1', roleIds: ['role-1'], roles: ['Sales'] }}
            departments={departments}
            jobs={jobs}
            positionNames={{ 'role-1': 'Sales' }}
            nameOf={() => 'HR Admin'}
            onChanged={onChanged}
          />
        </Wrapper>,
      );
    });
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });

    // 旧员工保存晚到完成，不得覆写新员工档案也不得触发 onChanged / toast
    await act(async () => {
      resolveSave({ profile: { ...existing, phone: '13899990000' } });
      await new Promise(r => setTimeout(r, 0));
    });
    expect(host.textContent).toContain('13900002222');
    expect(host.textContent).not.toContain('13899990000');
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('W93 S10: renders employeeNo and Drawer sub displayName verbatim without uiText wrapping', async () => {
    mocks.profile.mockResolvedValue({
      userId: 'u-emp', employeeNo: 'EMP-NO-RAW-42', displayName: '小组', positionId: 'role-1', position: 'Sales',
      hireDate: '2025-01-01', regularDate: null, contractType: 'FixedTerm', contractEnd: null,
      employmentStatus: 'Regular', phone: null, emergencyContact: null, workLocation: null, notes: null,
    } satisfies EmployeeProfile);
    mocks.employmentEvents.mockResolvedValue({ events: [] });
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <Wrapper>
          <EmployeeFile person={{ ...person, displayName: '小组' }} departments={departments} jobs={jobs} positionNames={{ 'role-1': 'Sales' }} nameOf={() => 'HR Admin'} />
        </Wrapper>,
      );
    });
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    expect(host.textContent).toContain('EMP-NO-RAW-42');
    await act(async () => getByRole(host, 'button', { name: 'Edit Employee Profile' }).click());
    const drawer = getByRole(document.body, 'dialog', { name: 'Edit Employee Profile' });
    expect(drawer.textContent).toContain('小组');
    expect(drawer.textContent).not.toContain('Team');
  });

  it('W127: renders employment events as a compact drawer list (no 4-col table stack) with clear rows in zh-CN and en-US', async () => {
    mocks.profile.mockResolvedValue({
      userId: 'u-emp', employeeNo: 'E-127', displayName: 'Alice Lin', positionId: 'role-2', position: 'Lead',
      hireDate: '2025-01-01', regularDate: '2025-04-01', contractType: 'FixedTerm', contractEnd: null,
      employmentStatus: 'Regular', phone: null, emergencyContact: null, workLocation: null, notes: null,
    } satisfies EmployeeProfile);
    mocks.employmentEvents.mockResolvedValue({
      events: [
        {
          id: 'ev-transfer', userId: 'u-emp', type: 'Transfer', effectiveDate: '2026-06-01',
          fromStatus: 'Regular', toStatus: 'Regular', fromDeptId: 'dept-1', toDeptId: null,
          fromPositionId: 'role-1', toPositionId: 'role-2', reason: 'Annual org adjustment', operatorId: 'hr-1', createdAt: '',
        },
        {
          id: 'ev-onboard', userId: 'u-emp', type: 'Onboard', effectiveDate: '2025-01-01',
          fromStatus: null, toStatus: 'Probation', fromDeptId: null, toDeptId: null,
          fromPositionId: null, toPositionId: null, reason: null, operatorId: 'hr-1', createdAt: '',
        },
      ] satisfies EmploymentEvent[],
    });

    await mount();
    expect(queryByRole(host, 'table', { name: '在职变动记录' })).toBeNull();
    const list = getByRole(host, 'list', { name: '在职变动记录' });
    const items = list.querySelectorAll('[role="listitem"]');
    expect(items).toHaveLength(2);
    expect(items[0].querySelector('.mist-mono')?.textContent).toBe('2026-06-01');
    expect(items[0].textContent).toContain('调岗');
    expect(items[0].textContent).toContain('Sales → （已删除岗位）');
    expect(items[0].textContent).toContain('部门 Fabric Dept → 公司顶层');
    expect(items[0].textContent).not.toContain('：');
    expect(items[0].textContent).toContain('Annual org adjustment');
    expect(items[0].textContent).toContain('办理人 HR Admin');
    expect(items[1].querySelector('.mist-mono')?.textContent).toBe('2025-01-01');
    expect(items[1].textContent).toContain('入职');

    await act(async () => root!.unmount());
    host.remove();
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    await mount();
    const enList = getByRole(host, 'list', { name: 'Job Change Records' });
    expect(enList.querySelectorAll('[role="listitem"]')).toHaveLength(2);
    expect(enList.textContent).toContain('Handler HR Admin');
    expect(enList.textContent).toContain('Department Fabric Dept → Company level');
    expect(enList.textContent).not.toContain('Department:');
    expect(enList.textContent).not.toContain('：');
    expect(enList.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  });
});
