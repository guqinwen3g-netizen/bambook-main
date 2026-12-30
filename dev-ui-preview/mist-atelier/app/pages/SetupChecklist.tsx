/**
 * fin9：新公司开户清单。按公司资料、部门、账号、业务分组、邮箱、银行账户、期初数据逐项判断，完成项不再显示；全部完成后整卡消失。
 * 只给公司管理员显示。业务部门按真实组织架构判定；无旧账与暂仅本人使用优先写入公司设置 state.settings.onboarding。
 */
import React from 'react';
import { CheckCircle2 } from 'lucide-react';
import { Banner, Button, Card, CardHeader, Checklist, useToast } from '../../../../components/mist';
import { uiText } from '../../../../services/interfaceLanguage';
import type { MistCommand, MistOnboardingSettings, MistState } from '../../../../server/src/shared/mistWorkspace';
import { useOptionalMistSession } from '../runtime/auth';
import * as mistWorkspace from '../runtime/workspace';
import { organizationApi, type OrgDepartment } from '../runtime/organization';

function useSafeOptionalMistWorkspace() {
  if (Object.prototype.hasOwnProperty.call(mistWorkspace, 'useOptionalMistWorkspace')) {
    return mistWorkspace.useOptionalMistWorkspace();
  }
  return undefined;
}

type Workspace = unknown;
type Go = (view: string, id?: string, target?: Record<string, string | undefined>) => void;
type CanAccessView = (view: string) => boolean;
type RunCommand = (command: MistCommand, options?: { expectedRevision?: number }) => Promise<unknown>;
export type SetupDepartment = Pick<OrgDepartment, 'id' | 'parentId' | 'status' | 'businessAttributes'>;
export interface SetupChecklistOptions {
  /** 实际组织架构部门列表；未提供时稳健降级，不用成员数替代判定。 */
  departments?: readonly SetupDepartment[] | null;
  /** 已确认本公司无历史未结旧账（显式传值优先于服务端设置与本地标记）。 */
  noOpeningBalanceConfirmed?: boolean;
  /** 已确认暂仅本人使用（显式传值优先于服务端设置）。 */
  soloAdminConfirmed?: boolean;
  /** 当前账号 ID（用于按账号与公司隔离本地兼容无旧账标记）。 */
  userId?: string | null;
}

export const NO_OPENING_BALANCE_EVENT = 'bambook:mist:no-opening-balance';
const memoryNoOpeningBalance = new Map<string, boolean>();

function noOpeningBalanceScopeKey(workspaceId: string | null | undefined, userId: string | null | undefined): string | null {
  const wid = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  const uid = typeof userId === 'string' ? userId.trim() : '';
  return wid && uid ? `${uid}:${wid}` : null;
}

export function noOpeningBalanceStorageKey(workspaceId: string, userId?: string | null): string {
  const scopeKey = noOpeningBalanceScopeKey(workspaceId, userId);
  return scopeKey ? `bambook.mist.no-opening-balance:${scopeKey}` : '';
}

export function clearNoOpeningBalanceMemory(): void {
  memoryNoOpeningBalance.clear();
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('bambook:mist:session-cleared', () => { clearNoOpeningBalanceMemory(); });
}

function workspaceIdOf(workspace: Workspace): string | undefined {
  if (!workspace || typeof workspace !== 'object') return undefined;
  const id = (workspace as { id?: unknown }).id;
  return typeof id === 'string' && id.trim() ? id.trim() : undefined;
}

function workspaceRevisionOf(workspace: Workspace): number | undefined {
  if (!workspace || typeof workspace !== 'object') return undefined;
  const revision = (workspace as { revision?: unknown }).revision;
  return typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
}

function workspaceDepartmentsOf(workspace: Workspace): readonly SetupDepartment[] | undefined {
  if (!workspace || typeof workspace !== 'object') return undefined;
  const depts = (workspace as { departments?: unknown }).departments;
  return Array.isArray(depts) ? (depts as readonly SetupDepartment[]) : undefined;
}

function isOpeningLedgerIncomplete(workspace: Workspace): boolean {
  if (!workspace || typeof workspace !== 'object') return false;
  const access = (workspace as { access?: { hidden?: Array<{ key?: string }>; manageableCustomerIds?: unknown } }).access;
  if (!access) return false;
  if (Array.isArray(access.manageableCustomerIds)) return true;
  const hidden = new Set((access.hidden ?? []).map(section => section?.key));
  return hidden.has('receivables') || hidden.has('receipts') || hidden.has('payables');
}

export function readNoOpeningBalanceConfirmed(workspaceId: string | null | undefined, userId?: string | null): boolean {
  const scopeKey = noOpeningBalanceScopeKey(workspaceId, userId);
  if (!scopeKey) return false;
  // Prefer in-memory fallback when a previous write could not persist to localStorage (e.g. quota exceeded).
  if (memoryNoOpeningBalance.has(scopeKey)) {
    return memoryNoOpeningBalance.get(scopeKey) === true;
  }
  try {
    const key = noOpeningBalanceStorageKey(workspaceId!, userId);
    if (key && globalThis.localStorage) {
      return globalThis.localStorage.getItem(key) === '1';
    }
  } catch {
    return false;
  }
  return false;
}

export function writeNoOpeningBalanceConfirmed(workspaceId: string | null | undefined, confirmed: boolean, userId?: string | null): boolean {
  const scopeKey = noOpeningBalanceScopeKey(workspaceId, userId);
  if (!scopeKey) return false;
  let persisted = false;
  try {
    const key = noOpeningBalanceStorageKey(workspaceId!, userId);
    if (key && globalThis.localStorage) {
      if (confirmed) globalThis.localStorage.setItem(key, '1');
      else globalThis.localStorage.removeItem(key);
      persisted = true;
      memoryNoOpeningBalance.delete(scopeKey);
    }
  } catch {
    persisted = false;
  }
  if (!persisted) {
    memoryNoOpeningBalance.set(scopeKey, confirmed);
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(NO_OPENING_BALANCE_EVENT, { detail: { workspaceId, userId, confirmed } }));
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

export function hasOpeningLedgerRecords(state: MistState | null | undefined): boolean {
  if (!state) return false;
  return state.invoices.some(i => Boolean((i as { opening?: unknown }).opening))
    || state.invoices.length > 0
    || state.receipts.length > 0
    || (state.payables?.bills?.length ?? 0) > 0
    || (state.payables?.payments?.length ?? 0) > 0;
}

export function setupItems(state: MistState, workspace?: Workspace, canAccessView?: CanAccessView, options?: SetupChecklistOptions) {
  const profile = state.settings.companyProfile, members = state.members?.length;
  const departments = options?.departments !== undefined ? (options.departments ?? undefined) : workspaceDepartmentsOf(workspace);
  const departmentsDone = departments !== undefined
    ? hasConfiguredBusinessDepartment(departments)
    : (state.teamScopes?.length ?? 0) > 0 || (state.platform?.employees ?? []).some(e => e.active && Boolean(e.department?.trim()));
  const serverNoOpening = state.settings?.onboarding?.noOpeningBalance;
  const noOpeningConfirmed = options?.noOpeningBalanceConfirmed !== undefined
    ? options.noOpeningBalanceConfirmed
    : typeof serverNoOpening === 'boolean'
      ? serverNoOpening
      : readNoOpeningBalanceConfirmed(workspaceIdOf(workspace), options?.userId);
  const soloAdminConfirmed = options?.soloAdminConfirmed !== undefined
    ? options.soloAdminConfirmed
    : state.settings?.onboarding?.soloAdmin === true;
  const accountsDone = members === undefined || members > 1 || soloAdminConfirmed;
  const openingDone = noOpeningConfirmed || hasOpeningLedgerRecords(state);
  const all = [
    { id: 'profile', label: '维护公司资料与单据抬头', done: !!profile?.legalName && !!profile?.address, go: ['settings', undefined, { section: 'profile' }] as const },
    { id: 'departments', label: '建立业务部门并配置业务属性', done: departmentsDone, go: ['hr', undefined, {}] as const },
    { id: 'accounts', label: '为自己与同事设置岗位及部门', done: accountsDone, go: ['admin-panel', undefined, {}] as const },
    { id: 'groups', label: '设置成员业务分组（成衣 / 面料）', done: !state.members?.length || (state.memberGroups || []).some(g => g.groups.length), go: ['settings', undefined, { section: 'access' }] as const },
    { id: 'mail', label: '接入公司邮箱', done: !!state.email?.accounts?.length, go: ['emails', undefined, {}] as const },
    { id: 'bank', label: '登记公司银行账户', done: !!state.bankAccounts?.length, go: ['payment-vouchers', undefined, { section: 'accounts' }] as const },
    { id: 'opening', label: '导入期初应收与应付', done: openingDone, go: ['data-center', undefined, { section: 'import' }] as const },
  ];
  return canAccessView ? all.filter(item => canAccessView(item.go[0])) : all;
}

export function SetupChecklist({
  state,
  workspace,
  canAdmin,
  canAccessView,
  go,
  departments: providedDepartments,
  userId: providedUserId,
  run,
  disabled,
}: {
  state: MistState;
  workspace: Workspace;
  canAdmin: boolean;
  canAccessView?: CanAccessView;
  go: Go;
  departments?: readonly SetupDepartment[];
  userId?: string;
  run?: RunCommand;
  disabled?: boolean;
}) {
  const session = useOptionalMistSession();
  const optionalWs = useSafeOptionalMistWorkspace();
  const toast = useToast();
  const workspaceId = workspaceIdOf(workspace);
  const propRevision = workspaceRevisionOf(workspace);
  const resolveRevision = () => {
    const liveRaw = optionalWs?.workspace?.id === workspaceId ? optionalWs?.getLiveRevision?.() : undefined;
    const liveRev = typeof liveRaw === 'number' && Number.isSafeInteger(liveRaw) && liveRaw >= 0 ? liveRaw : undefined;
    return liveRev !== undefined && propRevision !== undefined ? Math.max(liveRev, propRevision) : (liveRev ?? propRevision);
  };
  const userId = providedUserId ?? session?.user?.id;
  const scopeKey = `${userId ?? ''}:${workspaceId ?? ''}`;
  const scopeEpochRef = React.useRef(0);
  const aliveRef = React.useRef(true);
  React.useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const embeddedDepartments = workspaceDepartmentsOf(workspace);
  const canReadHr = canAccessView ? canAccessView('hr') : true;
  const [loadedDepartments, setLoadedDepartments] = React.useState<readonly SetupDepartment[] | undefined>(undefined);
  const [localNoOpeningConfirmed, setLocalNoOpeningConfirmed] = React.useState(() => readNoOpeningBalanceConfirmed(workspaceId, userId));
  const [savingKey, setSavingKey] = React.useState<keyof MistOnboardingSettings | null>(null);
  const [saveError, setSaveError] = React.useState('');
  const savingRef = React.useRef(false);

  React.useEffect(() => {
    scopeEpochRef.current += 1;
    setSaveError('');
    setSavingKey(null);
    savingRef.current = false;
  }, [scopeKey]);

  React.useEffect(() => {
    setLocalNoOpeningConfirmed(readNoOpeningBalanceConfirmed(workspaceId, userId));
    const storageKey = workspaceId ? noOpeningBalanceStorageKey(workspaceId, userId) : '';
    if (!storageKey || typeof window === 'undefined') return;
    const sync = () => setLocalNoOpeningConfirmed(readNoOpeningBalanceConfirmed(workspaceId, userId));
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === storageKey) sync();
    };
    window.addEventListener(NO_OPENING_BALANCE_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(NO_OPENING_BALANCE_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, [workspaceId, userId]);

  React.useEffect(() => {
    if (!canAdmin || providedDepartments !== undefined || embeddedDepartments !== undefined || session?.localMode) {
      setLoadedDepartments(undefined);
      return;
    }
    let live = true;
    const controller = new AbortController();
    const load = async () => {
      try {
        if (canReadHr) {
          const hr = await organizationApi.personnel(controller.signal);
          if (live && !controller.signal.aborted && Array.isArray(hr?.departments)) { setLoadedDepartments(hr.departments); return; }
        }
      } catch { if (!live || controller.signal.aborted) return; /* fall through to admin directory */ }
      if (!live || controller.signal.aborted) return;
      try {
        const accounts = await organizationApi.listAccounts(controller.signal);
        if (live && !controller.signal.aborted && Array.isArray(accounts?.departments)) setLoadedDepartments(accounts.departments);
      } catch { /* keep degraded fallback when org API is unavailable */ }
    };
    void load();
    return () => { live = false; controller.abort(); };
  }, [canAdmin, canReadHr, providedDepartments, embeddedDepartments, workspaceId, session?.sessionKey, session?.localMode]);

  const saveOnboarding = async (
    patch: Partial<MistOnboardingSettings>,
    successMessage: string,
    key: keyof MistOnboardingSettings,
  ) => {
    if (disabled || savingRef.current) return;
    if (!run) {
      if (patch.noOpeningBalance === true && workspaceId && userId) {
        writeNoOpeningBalanceConfirmed(workspaceId, true, userId);
        toast(uiText(successMessage));
      }
      return;
    }
    const boundEpoch = scopeEpochRef.current;
    savingRef.current = true;
    setSavingKey(key);
    setSaveError('');
    const expectedRevision = resolveRevision();
    try {
      await run(
        { type: 'settings.update', payload: { onboarding: patch } },
        expectedRevision !== undefined ? { expectedRevision } : undefined,
      );
      if (aliveRef.current && scopeEpochRef.current === boundEpoch) {
        if (typeof patch.noOpeningBalance === 'boolean' && workspaceId && userId) {
          writeNoOpeningBalanceConfirmed(workspaceId, patch.noOpeningBalance, userId);
        }
        toast(uiText(successMessage));
      }
    } catch (failure) {
      if (aliveRef.current && scopeEpochRef.current === boundEpoch) {
        const message = failure instanceof Error && failure.message ? failure.message : uiText('保存失败，请重试');
        setSaveError(message);
        toast(message, 'bad');
      }
    } finally {
      if (aliveRef.current && scopeEpochRef.current === boundEpoch) {
        savingRef.current = false;
        setSavingKey(null);
      }
    }
  };

  if (!canAdmin) return null;
  const needsGeneralManager = !!canAccessView && !canAccessView('orders') && !canAccessView('payment-vouchers');
  const departments = providedDepartments ?? embeddedDepartments ?? loadedDepartments;
  const serverNoOpening = state.settings?.onboarding?.noOpeningBalance;
  const noOpeningConfirmed = typeof serverNoOpening === 'boolean' ? serverNoOpening : localNoOpeningConfirmed;
  const soloAdminConfirmed = state.settings?.onboarding?.soloAdmin === true;
  const members = state.members?.length;
  const openingLedgerIncomplete = isOpeningLedgerIncomplete(workspace);
  const actionDisabled = Boolean(disabled || savingKey !== null);
  const items = setupItems(state, workspace, canAccessView, {
    departments,
    noOpeningBalanceConfirmed: noOpeningConfirmed,
    soloAdminConfirmed,
    userId,
  });
  const left = items.filter(i => !i.done);
  if (!left.length && !needsGeneralManager) return null;
  return <>
    {needsGeneralManager && <div className="mist-section"><Banner tone="warn" title={uiText('尚未任命首位总经理')} actions={<Button size="sm" variant="primary" onClick={() => go('admin-panel')}>{uiText('前往任命')}</Button>}>{uiText('当前账号尚未授予业务岗位，客户、订单与财务模块已暂时隐藏；请在「公司管理 → 账号」为自己或负责人授予「总经理」岗位以解锁全公司业务。')}</Banner></div>}
    {left.length > 0 && <Card className="mist-section">
      <CardHeader title={uiText(`开户清单 · 还剩 ${left.length} 项`)} />
      {saveError && <div className="mist-card-body"><Banner tone="bad" title={uiText('保存未完成')}>{saveError}</Banner></div>}
      <Checklist
        items={left.map(item => {
          let note: React.ReactNode;
          if (item.id === 'accounts' && members === 1 && run) {
            note = (
              <Button
                variant="quiet"
                size="sm"
                loading={savingKey === 'soloAdmin'}
                disabled={actionDisabled}
                onClick={event => {
                  event.stopPropagation();
                  void saveOnboarding({ soloAdmin: true }, '已确认暂仅本人使用', 'soloAdmin');
                }}
              >
                {uiText('暂仅本人使用')}
              </Button>
            );
          } else if (item.id === 'opening' && !openingLedgerIncomplete && (run || (workspaceId && userId))) {
            note = (
              <Button
                variant="quiet"
                size="sm"
                loading={savingKey === 'noOpeningBalance'}
                disabled={actionDisabled}
                onClick={event => {
                  event.stopPropagation();
                  void saveOnboarding({ noOpeningBalance: true }, '已确认无历史未结旧账', 'noOpeningBalance');
                }}
              >
                {uiText('无历史未结旧账')}
              </Button>
            );
          }
          return { label: uiText(item.label), done: false, note };
        })}
        onToggle={index => { const item = left[index]; if (item) go(item.go[0], item.go[1], { ...item.go[2] }); }}
      />
      {items.length - left.length > 0 && <div className="mist-card-body mist-note"><CheckCircle2 size={14} /> {uiText(`已完成 ${items.length - left.length} 项`)}</div>}
    </Card>}
  </>;
}
