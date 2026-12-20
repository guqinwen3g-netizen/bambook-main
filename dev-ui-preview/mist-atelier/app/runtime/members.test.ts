import { describe, expect, it } from 'vitest';
import type { MistState } from '../../../../server/src/shared/mistWorkspace';
import { readDevice } from '../../../../services/devicePreferences';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { workspaceMembers, memberSelectOptions, defaultMemberId } from './members';

const state = (members: Array<{ userId: string; name: string }>) => ({ members, memberGroups: [], customers: [], orders: [], devs: [], fabrics: [] }) as unknown as MistState;
describe('current company member names', () => {
  it('uses the active directory name for the library creator when another employee signs in', () => {
    const people = workspaceMembers({ ownerId: 'usr-creator', access: { companyLibrary: true } }, state([{ userId: 'usr-creator', name: '叶澄' }, { userId: 'sales', name: '唐玥' }]), { id: 'sales', displayName: '唐玥' });
    expect(memberSelectOptions(people)).toEqual([
      { value: 'usr-creator', label: '叶澄', preserveLabel: true },
      { value: 'sales', label: '唐玥', preserveLabel: true },
    ]);
    expect(defaultMemberId(people, 'sales')).toBe('sales');
  });
  it('prefers the current roster over stale viewer, business-group and document names', () => {
    const source = state([{ userId: 'creator', name: '现姓名' }]);
    source.memberGroups = [{ userId: 'creator', name: '旧姓名', groups: [] }];
    const people = workspaceMembers({ ownerId: 'creator' }, source, { id: 'creator', displayName: '旧登录姓名' });
    expect(people[0].name).toBe('现姓名');
  });
  it('does not reinsert a former library creator into the authoritative company roster', () => {
    const people = workspaceMembers({ ownerId: 'former', access: { companyLibrary: true } }, state([{ userId: 'sales', name: '唐玥' }]), { id: 'sales', displayName: '唐玥' });
    expect(people.map(person => person.id)).toEqual(['sales']);
  });
  it('retains the local-workspace owner fallback and avoids duplicate member options', () => {
    expect(workspaceMembers({ ownerId: 'local-owner' }, state([]), { id: 'local-owner', displayName: '本机负责人' })).toMatchObject([{ id: 'local-owner', name: '本机负责人', owner: true }]);
    expect(workspaceMembers({ ownerId: 'creator' }, state([{ userId: 'creator', name: '姓名' }]), null)).toHaveLength(1);
  });
});
it('names a local workspace owner from the owner profile instead of showing the account id', () => {
  const source = state([{ userId: 'sales', name: '顾言' }]); (source as any).settings = { ...(source as any).settings, profileName: '周敏' };
  expect(workspaceMembers({ ownerId: 'demo-reviewer' }, source, { id: 'sales', displayName: '顾言' }).find(m => m.id === 'demo-reviewer')?.name).toBe('周敏');
});

it('sets preserveLabel on all member options and translates former-member suffix in en-US without translating colliding names', async () => {
  const people = [
    { id: 'm-1', name: '确认关闭', groups: [], owner: false },
    { id: 'm-2', name: '财务报表', groups: [], owner: false },
    { id: 'm-3', name: '订单管理', groups: [], owner: false },
    { id: 'm-4', name: '订单管理', groups: [], owner: false },
  ];
  expect(memberSelectOptions(people, { current: { id: 'former-1', name: '确认关闭' } })).toEqual([
    { value: 'former-1', label: '确认关闭（已不在本公司）', preserveLabel: true },
    { value: 'm-1', label: '确认关闭', preserveLabel: true },
    { value: 'm-2', label: '财务报表', preserveLabel: true },
    { value: 'm-3', label: '订单管理 · m-3', preserveLabel: true },
    { value: 'm-4', label: '订单管理 · m-4', preserveLabel: true },
  ]);

  const prevLocale = readDevice('locale');
  try {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    expect(memberSelectOptions(people, { current: { id: 'former-1', name: '确认关闭' } })).toEqual([
      { value: 'former-1', label: '确认关闭 (No Longer in This Company)', preserveLabel: true },
      { value: 'm-1', label: '确认关闭', preserveLabel: true },
      { value: 'm-2', label: '财务报表', preserveLabel: true },
      { value: 'm-3', label: '订单管理 · m-3', preserveLabel: true },
      { value: 'm-4', label: '订单管理 · m-4', preserveLabel: true },
    ]);
    expect(memberSelectOptions(people, { current: { id: 'former-2', name: 'Alice' } })[0]).toEqual({
      value: 'former-2',
      label: 'Alice (No Longer in This Company)',
      preserveLabel: true,
    });
  } finally {
    setInterfaceLanguage(prevLocale);
  }
});
