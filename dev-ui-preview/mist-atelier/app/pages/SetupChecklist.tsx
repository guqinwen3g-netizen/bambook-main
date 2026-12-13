/**
 * fin9：新公司开户清单。按公司资料、部门、账号、业务分组、邮箱、银行账户、期初数据逐项判断，完成项不再显示；全部完成后整卡消失。
 * 只给公司管理员显示。业务部门按真实组织架构判定；零旧账新公司可在数据中心确认无历史未结旧账以结清期初项。
 */
import React from 'react';
import { CheckCircle2 } from 'lucide-react';
import { Banner, Button, Card, CardHeader, Checklist } from '../../../../components/mist';
import { uiText } from '../../../../services/interfaceLanguage';
import type { MistState } from '../../../../server/src/shared/mistWorkspace';
import { useOptionalMistSession } from '../runtime/auth';
import { organizationApi, type OrgDepartment } from '../runtime/organization';

type Workspace = unknown;
type Go = (view: string, id?: string, target?: Record<string, string | undefined>) => void;
type CanAccessView = (view: string) => boolean;
export type SetupDepartment = Pick<OrgDepartment, 'id' | 'parentId' | 'status' | 'businessAttributes'>;
export interface SetupChecklistOptions {
  /** 实际组织架构部门列表；未提供时稳健降级，不用成员数替代判定。 */
  departments?: readonly SetupDepartment[] | null;
  /** 已确认本公司无历史未结旧账（显式传值优先于本地工作区标记）。 */
  noOpeningBalanceConfirmed?: boolean;
}

export const NO_OPENING_BALANCE_EVENT = 'bambook:mist:no-opening-balance';
const memoryNoOpeningBalance = new Map<string, boolean>();

export function noOpeningBalanceStorageKey(workspaceId: string): string {
  return `bambook.mist.no-opening-balance:${workspaceId}`;
}

function workspaceIdOf(workspace: Workspace): string | undefined {
  if (!workspace || typeof workspace !== 'object') return undefined;
  const id = (workspace as { id?: unknown }).id;
  return typeof id === 'string' && id.trim() ? id.trim() : undefined;
}

function workspaceDepartmentsOf(workspace: Workspace): readonly SetupDepartment[] | undefined {
  if (!workspace || typeof workspace !== 'object') return undefined;
  const depts = (workspace as { departments?: unknown }).departments;
  return Array.isArray(depts) ? (depts as readonly SetupDepartment[]) : undefined;
}

export function readNoOpeningBalanceConfirmed(workspaceId: string | null | undefined): boolean {
  if (!workspaceId) return false;
  try {
    if (globalThis.localStorage) {
      return globalThis.localStorage.getItem(noOpeningBalanceStorageKey(workspaceId)) === '1';
    }
  } catch {
    // Fallback to in-memory map when storage is blocked.
  }
  return memoryNoOpeningBalance.get(workspaceId) === true;
}

export function writeNoOpeningBalanceConfirmed(workspaceId: string | null | undefined, confirmed: boolean): boolean {
  if (!workspaceId) return false;
  if (confirmed) memoryNoOpeningBalance.set(workspaceId, true);
  else memoryNoOpeningBalance.delete(workspaceId);
  let persisted = true;
  try {
    const key = noOpeningBalanceStorageKey(workspaceId);
    if (confirmed) globalThis.localStorage?.setItem(key, '1');
    else globalThis.localStorage?.removeItem(key);
  } catch {
    persisted = false;
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(NO_OPENING_BALANCE_EVENT, { detail: { workspaceId, confirmed } }));
  }
  return persisted;
}

export function hasConfiguredBusinessDepartment(departments: readonly SetupDepartment[]): boolean {
  const active = departments.filter(d => !d.status || d.status === 'active');
  const businessDepts = active.filter(d => Boolean(d.parentId));
  if (!businessDepts.length) return false;
  const carriesAttributes = businessDepts.some(d => Array.isArray(d.businessAttributes));
  return carriesAttributes
    ? businessDepts.some(d => Array.isArray(d.businessAttributes) && d.businessAttributes.length > 0)
    : true;
}

export function setupItems(state: MistState, workspace?: Workspace, canAccessView?: CanAccessView, options?: SetupChecklistOptions) {
  const profile = state.settings.companyProfile, members = state.members?.length;
  const departments = options?.departments !== undefined ? (options.departments ?? undefined) : workspaceDepartmentsOf(workspace);
  const departmentsDone = departments !== undefined
    ? hasConfiguredBusinessDepartment(departments)
    : (state.teamScopes?.length ?? 0) > 0 || (state.platform?.employees ?? []).some(e => e.active && Boolean(e.department?.trim()));
  const noOpeningConfirmed = options?.noOpeningBalanceConfirmed ?? readNoOpeningBalanceConfirmed(workspaceIdOf(workspace));
  const openingDone = noOpeningConfirmed
    || state.invoices.some(i => (i as { opening?: unknown }).opening)
    || state.invoices.length > 0
    || (state.payables?.bills || []).length > 0;
  const all = [
    { id: 'profile', label: '维护公司资料与单据抬头', done: !!profile?.legalName && !!profile?.address, go: ['settings', undefined, { section: 'profile' }] as const },
    { id: 'departments', label: '建立业务部门并配置业务属性', done: departmentsDone, go: ['hr', undefined, {}] as const },
    { id: 'accounts', label: '为自己与同事设置岗位及部门', done: members === undefined || members > 1, go: ['admin-panel', undefined, {}] as const },
    { id: 'groups', label: '设置成员业务分组（成衣 / 面料）', done: !state.members?.length || (state.memberGroups || []).some(g => g.groups.length), go: ['settings', undefined, { section: 'access' }] as const },
    { id: 'mail', label: '接入公司邮箱', done: !!state.email?.accounts?.length, go: ['emails', undefined, {}] as const },
    { id: 'bank', label: '登记公司银行账户', done: !!state.bankAccounts?.length, go: ['payment-vouchers', undefined, { section: 'accounts' }] as const },
    { id: 'opening', label: '导入期初应收与应付', done: openingDone, go: ['data-center', undefined, { section: 'import' }] as const },
  ];
  return canAccessView ? all.filter(item => canAccessView(item.go[0])) : all;
}

export function SetupChecklist({ state, workspace, canAdmin, canAccessView, go, departments: providedDepartments }: {
  state: MistState;
  workspace: Workspace;
  canAdmin: boolean;
  canAccessView?: CanAccessView;
  go: Go;
  departments?: readonly SetupDepartment[];
}) {
  const session = useOptionalMistSession();
  const workspaceId = workspaceIdOf(workspace);
  const embeddedDepartments = workspaceDepartmentsOf(workspace);
  const canReadHr = canAccessView ? canAccessView('hr') : true;
  const [loadedDepartments, setLoadedDepartments] = React.useState<readonly SetupDepartment[] | undefined>(undefined);
  const [noOpeningConfirmed, setNoOpeningConfirmed] = React.useState(() => readNoOpeningBalanceConfirmed(workspaceId));

  React.useEffect(() => {
    setNoOpeningConfirmed(readNoOpeningBalanceConfirmed(workspaceId));
    if (!workspaceId || typeof window === 'undefined') return;
    const sync = () => setNoOpeningConfirmed(readNoOpeningBalanceConfirmed(workspaceId));
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === noOpeningBalanceStorageKey(workspaceId)) sync();
    };
    window.addEventListener(NO_OPENING_BALANCE_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(NO_OPENING_BALANCE_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, [workspaceId]);

  React.useEffect(() => {
    if (!canAdmin || providedDepartments !== undefined || embeddedDepartments !== undefined || session?.localMode) {
      setLoadedDepartments(undefined);
      return;
    }
    let live = true;
    const load = async () => {
      try {
        if (canReadHr) {
          const hr = await organizationApi.personnel();
          if (live && Array.isArray(hr?.departments)) { setLoadedDepartments(hr.departments); return; }
        }
      } catch { /* fall through to admin directory */ }
      try {
        const accounts = await organizationApi.listAccounts();
        if (live && Array.isArray(accounts?.departments)) setLoadedDepartments(accounts.departments);
      } catch { /* keep degraded fallback when org API is unavailable */ }
    };
    void load();
    return () => { live = false; };
  }, [canAdmin, canReadHr, providedDepartments, embeddedDepartments, workspaceId, session?.sessionKey, session?.localMode]);

  if (!canAdmin) return null;
  const needsGeneralManager = !!canAccessView && !canAccessView('orders') && !canAccessView('payment-vouchers');
  const departments = providedDepartments ?? embeddedDepartments ?? loadedDepartments;
  const items = setupItems(state, workspace, canAccessView, { departments, noOpeningBalanceConfirmed: noOpeningConfirmed });
  const left = items.filter(i => !i.done);
  if (!left.length && !needsGeneralManager) return null;
  return <>
    {needsGeneralManager && <div className="mist-section"><Banner tone="warn" title={uiText('尚未任命首位总经理')} actions={<Button size="sm" variant="primary" onClick={() => go('admin-panel')}>{uiText('前往任命')}</Button>}>{uiText('当前账号尚未授予业务岗位，客户、订单与财务模块已暂时隐藏；请在「公司管理 → 账号」为自己或负责人授予「总经理」岗位以解锁全公司业务。')}</Banner></div>}
    {left.length > 0 && <Card className="mist-section">
      <CardHeader title={uiText(`开户清单 · 还剩 ${left.length} 项`)} />
      <Checklist items={left.map(i => ({ label: uiText(i.label), done: false }))} onToggle={index => { const item = left[index]; if (item) go(item.go[0], item.go[1], { ...item.go[2] }); }} />
      {items.length - left.length > 0 && <div className="mist-card-body mist-note"><CheckCircle2 size={14} /> {uiText(`已完成 ${items.length - left.length} 项`)}</div>}
    </Card>}
  </>;
}
