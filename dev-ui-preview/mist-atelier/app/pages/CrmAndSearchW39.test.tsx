// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllByRole, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { developmentDomain } from '../../../../server/src/shared/mistDevelopmentDomain';
import { Nav, type Route } from '../nav';
import { workspaceSearchRecords } from '../runtime/search';

const bridge = vi.hoisted(() => ({
  workspace: null as any,
  session: null as any,
}));

vi.mock('../runtime/workspace', () => ({
  MistWorkspaceProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useMistWorkspace: () => bridge.workspace,
  useOptionalMistWorkspace: () => bridge.workspace,
  mistApiRequest: vi.fn(async (path: string) => (path.includes('/voice/status') ? { configured: false } : { items: [] })),
}));
vi.mock('../runtime/auth', () => {
  const useMistSession = () => bridge.session;
  return { useMistSession, useOptionalMistSession: useMistSession };
});
vi.mock('../runtime/organizationContext', () => ({
  useOrganizationContext: () => ({ teams: [], loading: false, error: '', retry: vi.fn() }),
}));
vi.mock('../runtime/xiaozhuActivity', () => ({
  useXiaozhuActivity: () => [null],
  xiaozhuActivityLabel: () => '',
}));
vi.mock('../runtime/reviews', () => ({
  MistReviewProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  MistReviewButton: () => null,
  useOptionalMistReviews: () => null,
}));
vi.mock('../pagePreload', () => ({
  preloadPagesWhenIdle: () => () => {},
}));

import { CustomerPage } from './CustomerPage';
import { quoteOriginStorageKey } from './CustomerRelations';
import { QuotationPage } from './modules/QuotationModulePage';
import { SearchPage } from './SearchPage';
import { NotificationsPage } from './NotificationsPage';
import WorkspaceApp from '../WorkspaceApp';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
let state: MistState;
const go = vi.fn();
const openAI = vi.fn();

function makeSession(overrides: Partial<{
  id: string;
  displayName: string;
  localMode: boolean;
  permissions: string[];
  deniedViews: string[];
  roles: string[];
  roleIds: string[];
  platformRole: string;
  platformCompany: { companyId: string; companyName: string };
}> = {}) {
  const perms = new Set(overrides.permissions ?? ['relations:read', 'relations:write', 'crm:read', 'products:read', 'products:write', 'quotations:read', 'quotations:write', 'orders:read', 'orders:write', 'invoices:read']);
  const deniedViews = new Set(overrides.deniedViews ?? []);
  return {
    status: 'authenticated' as const,
    sessionKey: `w39-${overrides.id || 'sales-1'}`,
    user: {
      id: overrides.id ?? 'sales-1',
      displayName: overrides.displayName ?? '云端业务员',
      email: 'sales@bambook.example',
      roles: overrides.roles ?? ['sales'],
      roleIds: overrides.roleIds ?? ['role-sales'],
      permissions: [...perms],
      permissionCeiling: [...perms],
      platformRole: overrides.platformRole,
      platformCompany: overrides.platformCompany,
    },
    localMode: overrides.localMode ?? false,
    hasPermission: (scope: string) => perms.has(scope),
    hasRole: (...roles: string[]) => roles.some(r => (overrides.roles ?? ['sales']).includes(r)),
    canAccessView: (view: string) => !deniedViews.has(String(view)),
  };
}

function makeWorkspace(nextState: MistState, access?: { role?: string; canManageMembers?: boolean; hidden?: unknown[]; manageableCustomerIds?: string[] }) {
  return {
    state: nextState,
    workspace: {
      id: 'ws-w39',
      ownerId: 'owner-1',
      name: '模拟云端公司',
      revision: 3,
      state: nextState,
      ...(access ? { access: { role: 'member', canManageMembers: false, hidden: [], ...access } } : {}),
    },
    loading: false,
    saving: false,
    error: '',
    pending: null,
    pendingCreate: null,
    run: vi.fn(async () => ({ requestId: 'req-w39', revision: 4, result: { id: 'saved-w39' } })),
    refresh: vi.fn(),
    downloadFile: vi.fn(),
    uploadFile: vi.fn(),
    fileUrl: vi.fn(() => ''),
    dismissError: vi.fn(),
    dismissRejection: vi.fn(),
  };
}

async function mountWithNav(node: React.ReactElement, route: Route) {
  if (!host) {
    host = document.createElement('div');
    document.body.append(host);
  }
  if (!root) root = createRoot(host);
  await act(async () =>
    root!.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI }}>
            {node}
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    ),
  );
}

async function fillControl(scope: ParentNode, label: string, value: string) {
  const element = scope.querySelector(`[aria-label="${label}"]`) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  expect(element, label).toBeTruthy();
  await act(async () => {
    const proto = element.tagName === 'SELECT'
      ? HTMLSelectElement.prototype
      : element.tagName === 'TEXTAREA'
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

beforeEach(() => {
  go.mockReset();
  openAI.mockReset();
  sessionStorage.clear();
  window.history.replaceState({}, '', '/?view=cockpit');
  let seq = 0;
  const ctx: MistContext = { id: () => `w39-${++seq}`, now: '2026-10-16T08:00:00.000Z', actorName: '云端业务员', actorId: 'sales-1' };
  state = createMistState(ctx, 'demo');
  for (const relation of state.market.relations) delete relation.hold;
  bridge.session = makeSession();
  bridge.workspace = makeWorkspace(state);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  host = undefined as any;
  document.body.innerHTML = '';
  sessionStorage.clear();
});

describe('W39-3.1 CRM cloud write unlock, non-order receivables, and cancelled dev quote filtering', () => {
  it('unlocks follow-ups and opportunities on own/managed customers without legacy crm:write, while keeping foreign customers strictly read-only', async () => {
    const ownCustomer = {
      id: 'cust-own', code: 'CUS-OWN', name: '本人客户公司', country: 'US', city: 'New York', industry: '服装',
      owner: '云端业务员', ownerId: 'sales-1', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 0, since: '2025-01-01',
    };
    const teamCustomer = {
      id: 'cust-team', code: 'CUS-TEAM', name: '组员客户公司', country: 'DE', city: 'Berlin', industry: '服装',
      owner: '组员乙', ownerId: 'sales-2', grade: 'A', currency: 'EUR', terms: 'T/T', incoterm: 'FOB', categories: '面料', creditLimit: 0, since: '2025-03-01',
    };
    const foreignCustomer = {
      id: 'cust-foreign', code: 'CUS-OUT', name: '跨组客户公司', country: 'FR', city: 'Paris', industry: '服装',
      owner: '外组丙', ownerId: 'sales-other', grade: 'B', currency: 'EUR', terms: 'T/T', incoterm: 'CIF', categories: '成衣', creditLimit: 0, since: '2025-06-01',
    };
    state.customers = [ownCustomer, teamCustomer, foreignCustomer];
    state.crm.followUps = [
      { id: 'fu-own', customerId: 'cust-own', method: 'call', content: '确认秋冬报价', at: '2026-10-15T06:00:00Z', nextDate: '', nextTaskId: '', link: null, actor: '云端业务员', createdAt: '2026-10-15T06:00:00Z' },
      { id: 'fu-team', customerId: 'cust-team', method: 'call', content: '跟进组员大货', at: '2026-10-15T06:00:00Z', nextDate: '', nextTaskId: '', link: null, actor: '组员乙', createdAt: '2026-10-15T06:00:00Z' },
      { id: 'fu-foreign', customerId: 'cust-foreign', method: 'call', content: '跨组跟进记录', at: '2026-10-15T06:00:00Z', nextDate: '', nextTaskId: '', link: null, actor: '外组丙', createdAt: '2026-10-15T06:00:00Z' },
    ];
    state.crm.opportunities = [
      { id: 'opp-own-open', customerId: 'cust-own', title: '本人进行中商机', domain: 'garment', stage: 'intent', amount: '12000', currency: 'USD', expectedDate: '2026-12-01', owner: '云端业务员', ownerId: 'sales-1', note: '', lossReason: '', devIds: [], quotationIds: [], orderIds: [], history: [], createdAt: '2026-10-10T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z' },
      { id: 'opp-own-lost', customerId: 'cust-own', title: '本人已流失商机', domain: 'garment', stage: 'lost', amount: '8000', currency: 'USD', expectedDate: '2026-11-01', owner: '云端业务员', ownerId: 'sales-1', note: '', lossReason: '预算调整', devIds: [], quotationIds: [], orderIds: [], history: [], createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' },
      { id: 'opp-foreign-open', customerId: 'cust-foreign', title: '跨组商机', domain: 'garment', stage: 'intent', amount: '9000', currency: 'EUR', expectedDate: '2026-12-10', owner: '外组丙', ownerId: 'sales-other', note: '', lossReason: '', devIds: [], quotationIds: [], orderIds: [], history: [], createdAt: '2026-10-10T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z' },
    ];

    // 1. 正式云端业务员：仅持有 relations:write，不持有废止的 crm:write
    bridge.session = makeSession({
      id: 'sales-1',
      localMode: false,
      permissions: ['relations:read', 'relations:write', 'crm:read', 'products:write', 'quotations:write'],
    });
    expect(bridge.session.hasPermission('crm:write')).toBe(false);
    bridge.workspace = makeWorkspace(state, { manageableCustomerIds: ['cust-own'] });

    // 本人客户：完整解锁记跟进、新建商机、推进/编辑/流失/重开、作废跟进
    await mountWithNav(<CustomerPage />, { view: 'crm', id: 'cust-own', customerId: 'cust-own', section: 'opportunities' });
    expect(queryByRole(host, 'button', { name: '记跟进' })).not.toBeNull();
    expect(queryByRole(host, 'button', { name: '新建商机' })).not.toBeNull();
    expect(queryByRole(host, 'button', { name: '记录跟进' })).not.toBeNull();
    expect(queryByRole(host, 'button', { name: '作废此条' })).not.toBeNull();

    // 打开进行中商机抽屉 -> 推进/编辑/流失按钮均可见
    const openRow = [...host.querySelectorAll('[role="row"]')].find(el => el.textContent?.includes('本人进行中商机')) as HTMLElement;
    await act(async () => openRow.click());
    const openDrawer = getByRole(document.body, 'dialog', { name: '本人进行中商机' });
    expect(queryByRole(openDrawer, 'button', { name: '推进到打样' })).not.toBeNull();
    expect(queryByRole(openDrawer, 'button', { name: '编辑 / 关联' })).not.toBeNull();
    expect(queryByRole(openDrawer, 'button', { name: '标记流失' })).not.toBeNull();
    await act(async () => getByRole(openDrawer, 'button', { name: '关闭' }).click());

    // 打开已流失商机抽屉 -> 重新打开按钮可见
    const lostRow = [...host.querySelectorAll('[role="row"]')].find(el => el.textContent?.includes('本人已流失商机')) as HTMLElement;
    await act(async () => lostRow.click());
    const lostDrawer = getByRole(document.body, 'dialog', { name: '本人已流失商机' });
    expect(queryByRole(lostDrawer, 'button', { name: '重新打开' })).not.toBeNull();
    await act(async () => getByRole(lostDrawer, 'button', { name: '关闭' }).click());

    // 跨组非管辖客户：严格只读（全部写操作隐藏）
    await mountWithNav(<CustomerPage />, { view: 'crm', id: 'cust-foreign', customerId: 'cust-foreign', section: 'opportunities' });
    expect(queryByRole(host, 'button', { name: '记跟进' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '新建商机' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '记录跟进' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '作废此条' })).toBeNull();
    const foreignRow = [...host.querySelectorAll('[role="row"]')].find(el => el.textContent?.includes('跨组商机')) as HTMLElement;
    await act(async () => foreignRow.click());
    const foreignDrawer = getByRole(document.body, 'dialog', { name: '跨组商机' });
    expect(queryByRole(foreignDrawer, 'button', { name: '推进到打样' })).toBeNull();
    expect(queryByRole(foreignDrawer, 'button', { name: '编辑 / 关联' })).toBeNull();
    expect(queryByRole(foreignDrawer, 'button', { name: '标记流失' })).toBeNull();
    await act(async () => getByRole(foreignDrawer, 'button', { name: '关闭' }).click());

    // 2. 正式云端部门主管（无 crm:write）：对管辖组员客户解锁，对跨组客户只读
    bridge.session = makeSession({
      id: 'manager-1',
      displayName: '业务主管',
      localMode: false,
      permissions: ['relations:read', 'relations:write', 'crm:read'],
    });
    bridge.workspace = makeWorkspace(state, { manageableCustomerIds: ['cust-own', 'cust-team'] });
    await mountWithNav(<CustomerPage />, { view: 'crm', id: 'cust-team', customerId: 'cust-team', section: 'followups' });
    expect(queryByRole(host, 'button', { name: '记跟进' })).not.toBeNull();
    expect(queryByRole(host, 'button', { name: '记录跟进' })).not.toBeNull();
    expect(queryByRole(host, 'button', { name: '作废此条' })).not.toBeNull();

    // 3. 只读岗位即使误持历史 crm:write，没有 relations:write 也绝不解锁
    bridge.session = makeSession({
      id: 'viewer-1',
      localMode: false,
      permissions: ['relations:read', 'crm:read', 'crm:write'],
    });
    bridge.workspace = makeWorkspace(state, { manageableCustomerIds: ['cust-own'] });
    await mountWithNav(<CustomerPage />, { view: 'crm', id: 'cust-own', customerId: 'cust-own', section: 'followups' });
    expect(queryByRole(host, 'button', { name: '记跟进' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '记录跟进' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '作废此条' })).toBeNull();
  });

  it('includes order, development-fee, sample-fee and opening receivables in follow-up linkOptions while excluding pending, rejected, voided, settled and other-customer invoices', async () => {
    const customer = state.customers[0];
    customer.ownerId = 'sales-1';
    const otherCustomer = state.customers[1] ?? { ...customer, id: 'cust-other', code: 'CUS-O', name: '其他客户' };
    if (state.customers.length < 2) state.customers.push(otherCustomer);

    const ownDev = state.devs[0];
    ownDev.customerId = customer.id;
    const otherDev = state.devs[1] ?? { ...ownDev, id: 'dev-other', customerId: otherCustomer.id };
    otherDev.customerId = otherCustomer.id;
    const ownOrder = state.orders[0];
    ownOrder.customerId = customer.id;
    const templateInv = state.invoices[0];

    state.invoices = [
      // 应纳入的 4 类有效未收应收
      { ...templateInv, id: 'inv-order', code: 'INV-ORD-01', orderId: ownOrder.id, customerId: undefined, devId: undefined, currency: 'USD', amount: 1000, open: 450, voidedAt: undefined, financeStatus: undefined },
      { ...templateInv, id: 'inv-dev-fee', code: 'INV-DEV-02', orderId: '', devId: ownDev.id, customerId: undefined, currency: 'USD', amount: 300, open: 300, voidedAt: undefined, financeStatus: undefined },
      { ...templateInv, id: 'inv-sample-fee', code: 'INV-SMP-03', orderId: '', customerId: customer.id, devId: undefined, currency: 'USD', amount: 120, open: 120, voidedAt: undefined, financeStatus: undefined },
      { ...templateInv, id: 'inv-opening', code: 'INV-OPN-04', orderId: '', customerId: customer.id, devId: undefined, opening: { originalAmount: 2000, note: '期初', registeredAt: '2026-01-01T00:00:00Z', registeredBy: '财务' }, currency: 'EUR', amount: 2000, open: 800, voidedAt: undefined, financeStatus: undefined },
      // 必须排除的 5 类发票
      { ...templateInv, id: 'inv-settled', code: 'INV-ZERO-05', orderId: '', customerId: customer.id, currency: 'USD', amount: 100, open: 0, voidedAt: undefined, financeStatus: undefined },
      { ...templateInv, id: 'inv-voided', code: 'INV-VOID-06', orderId: '', customerId: customer.id, currency: 'USD', amount: 100, open: 100, voidedAt: '2026-10-12T00:00:00Z', financeStatus: undefined },
      { ...templateInv, id: 'inv-pending', code: 'INV-PEND-07', orderId: ownOrder.id, customerId: customer.id, currency: 'USD', amount: 100, open: 100, voidedAt: undefined, financeStatus: 'pending' },
      { ...templateInv, id: 'inv-rejected', code: 'INV-REJ-08', orderId: '', customerId: customer.id, currency: 'USD', amount: 100, open: 100, voidedAt: undefined, financeStatus: 'rejected' },
      { ...templateInv, id: 'inv-other-dev', code: 'INV-OTH-09', orderId: '', devId: otherDev.id, customerId: undefined, currency: 'USD', amount: 500, open: 500, voidedAt: undefined, financeStatus: undefined },
    ] as any;

    bridge.session = makeSession({ id: 'sales-1', localMode: false, permissions: ['relations:read', 'relations:write', 'crm:read'] });
    bridge.workspace = makeWorkspace(state, { manageableCustomerIds: [customer.id] });

    await mountWithNav(<CustomerPage />, { view: 'crm', id: customer.id, customerId: customer.id, section: 'followups' });
    await act(async () => getByRole(host, 'button', { name: '记录跟进' }).click());

    const dialog = getByRole(document.body, 'dialog', { name: '记录跟进' });
    const linkSelect = dialog.querySelector('[aria-label="关联对象"]') as HTMLSelectElement;
    expect(linkSelect).toBeTruthy();
    const values = [...linkSelect.options].map(o => o.value);
    expect(values).toContain('invoice:inv-order');
    expect(values).toContain('invoice:inv-dev-fee');
    expect(values).toContain('invoice:inv-sample-fee');
    expect(values).toContain('invoice:inv-opening');
    expect(values).not.toContain('invoice:inv-settled');
    expect(values).not.toContain('invoice:inv-voided');
    expect(values).not.toContain('invoice:inv-pending');
    expect(values).not.toContain('invoice:inv-rejected');
    expect(values).not.toContain('invoice:inv-other-dev');

    // 选择开发打样费发票保存跟进
    await fillControl(dialog, '跟进内容', '催收打样费发票 INV-DEV-02');
    await fillControl(dialog, '关联对象', 'invoice:inv-dev-fee');
    await act(async () => getByRole(dialog, 'button', { name: '保存跟进' }).click());
    expect(bridge.workspace.run).toHaveBeenCalledWith({
      type: 'crm.followUp.save',
      payload: expect.objectContaining({
        customerId: customer.id,
        content: '催收打样费发票 INV-DEV-02',
        link: { kind: 'invoice', id: 'inv-dev-fee' },
      }),
    }, expect.objectContaining({ expectedRevision: 3 }));
  });

  it('skips cancelled developments in opportunity approvedVersionFor and quotation sourceOptions, and returns to customer opportunities when quoting from CRM opportunity', async () => {
    const customer = state.customers[0];
    customer.ownerId = 'sales-1';
    customer.incoterm = 'FOB 上海';
    customer.terms = 'T/T 30% 定金，70% 发货前付清';

    const activeDev = state.devs[0];
    activeDev.customerId = customer.id;
    activeDev.customer = customer.name;
    delete (activeDev as any).closure;
    const activeVersion = state.versions.find(v => v.devId === activeDev.id)!;
    activeDev.currentVersionId = activeVersion.id;
    activeVersion.confirmations = [
      { id: 'cf-act', result: 'approved', confirmer: '客户', organization: customer.name, confirmedAt: '2026-10-14T00:00:00Z', basis: '邮件', originalText: 'OK', recordedAt: '2026-10-14T00:00:00Z', recordedBy: '云端业务员' },
    ];

    const cancelledDev = state.devs[1] ?? structuredClone(activeDev);
    cancelledDev.id = 'dev-cancelled';
    cancelledDev.code = 'DEV-CANCELLED';
    cancelledDev.name = '已取消开发案';
    cancelledDev.customerId = customer.id;
    cancelledDev.customer = customer.name;
    cancelledDev.closure = { kind: 'cancelled', reason: '客户撤单', at: '2026-10-15T00:00:00Z', actor: '云端业务员' } as any;
    const cancelledVersion = {
      ...structuredClone(activeVersion),
      id: 'ver-cancelled',
      devId: cancelledDev.id,
      label: 'V1-取消',
      confirmations: [
        { id: 'cf-can', result: 'approved', confirmer: '客户', organization: customer.name, confirmedAt: '2026-10-14T00:00:00Z', basis: '邮件', originalText: 'OK', recordedAt: '2026-10-14T00:00:00Z', recordedBy: '云端业务员' },
      ],
    };
    cancelledDev.currentVersionId = cancelledVersion.id;
    cancelledDev.versionIds = [cancelledVersion.id];
    if (!state.devs.some(d => d.id === cancelledDev.id)) state.devs.push(cancelledDev);
    state.versions.push(cancelledVersion as any);

    const productFromCancelled = {
      ...structuredClone(state.market.products[0]),
      id: 'prod-from-cancelled',
      sku: 'SKU-CAN-01',
      name: '源自已取消开发案产品',
      status: 'active',
      sourceDevId: cancelledDev.id,
      sourceVersionId: cancelledVersion.id,
    };
    state.market.products.push(productFromCancelled as any);

    state.crm.opportunities = [
      {
        id: 'opp-mixed', customerId: customer.id, title: '混合开发案商机', domain: 'garment', stage: 'sampling',
        amount: '30000', currency: 'USD', expectedDate: '2026-12-01', owner: '云端业务员', ownerId: 'sales-1',
        note: '', lossReason: '', devIds: [activeDev.id, cancelledDev.id], quotationIds: [], orderIds: [], history: [],
        createdAt: '2026-10-10T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z',
      },
      {
        id: 'opp-only-cancelled', customerId: customer.id, title: '仅已取消开发案商机', domain: 'garment', stage: 'sampling',
        amount: '15000', currency: 'USD', expectedDate: '2026-12-05', owner: '云端业务员', ownerId: 'sales-1',
        note: '', lossReason: '', devIds: [cancelledDev.id], quotationIds: [], orderIds: [], history: [],
        createdAt: '2026-10-11T00:00:00Z', updatedAt: '2026-10-11T00:00:00Z',
      },
    ];

    bridge.session = makeSession({ id: 'sales-1', localMode: false, permissions: ['relations:read', 'relations:write', 'crm:read', 'quotations:read', 'quotations:write', 'products:read'] });
    bridge.workspace = makeWorkspace(state, { manageableCustomerIds: [customer.id] });

    // 1) 仅已取消开发案商机 -> 发起报价回退 new-for-customer，不携带已取消版本
    await mountWithNav(<CustomerPage />, { view: 'crm', id: customer.id, customerId: customer.id, section: 'opportunities' });
    const cancelledOppRow = [...host.querySelectorAll('[role="row"]')].find(el => el.textContent?.includes('仅已取消开发案商机')) as HTMLElement;
    await act(async () => cancelledOppRow.click());
    const cancelledDrawer = getByRole(document.body, 'dialog', { name: '仅已取消开发案商机' });
    await act(async () => getByRole(cancelledDrawer, 'button', { name: '发起报价' }).click());
    expect(go).toHaveBeenCalledWith('quotations', undefined, { customerId: customer.id, section: 'new-for-customer' });
    await act(async () => getByRole(cancelledDrawer, 'button', { name: '关闭' }).click());

    // 2) 混合开发案商机 -> 跳过更新的已取消开发案，选择未取消的 activeVersion
    go.mockReset();
    const mixedOppRow = [...host.querySelectorAll('[role="row"]')].find(el => el.textContent?.includes('混合开发案商机')) as HTMLElement;
    await act(async () => mixedOppRow.click());
    const mixedDrawer = getByRole(document.body, 'dialog', { name: '混合开发案商机' });
    await act(async () => getByRole(mixedDrawer, 'button', { name: '发起报价' }).click());
    expect(go).toHaveBeenCalledWith('quotations', undefined, { customerId: customer.id, section: `version:${activeVersion.id}` });
    const quoteTarget = go.mock.calls[0][2] as { customerId: string; section: string };

    // 3) 衔接进入 QuotationPage（真实模拟 WorkspaceApp 冷加载 workspace=null -> workspace={ id } 的 key remount）：
    //    workspace 未就绪时 fail closed 不消费/串台；就绪后消费本账号本公司的标记并持久化到历史条目
    const scopedOriginKey = quoteOriginStorageKey('sales-1', 'ws-w39')!;
    const foreignOriginKey = quoteOriginStorageKey('sales-2', 'ws-w39')!;
    expect(sessionStorage.getItem('bambook:mist:quote-origin')).toBeNull();
    expect(sessionStorage.getItem(scopedOriginKey)).not.toBeNull();
    sessionStorage.setItem(foreignOriginKey, JSON.stringify({ kind: 'crm-opportunity', customerId: customer.id, section: 'new-for-customer' }));
    go.mockReset();
    window.history.pushState({ ...window.history.state, mistDepth: 1 }, '', `/?view=quotations&customerId=${customer.id}&section=${encodeURIComponent(quoteTarget.section)}`);
    await act(async () => root!.unmount());
    root = undefined;
    bridge.workspace = { ...bridge.workspace, state: null, workspace: null, loading: true };
    await mountWithNav(<QuotationPage key={bridge.workspace.workspace?.id || 'cold'} />, { view: 'quotations', customerId: quoteTarget.customerId, section: quoteTarget.section });
    // 冷加载尚未确定 workspace.id，不提前消费或误认他人标记
    expect(sessionStorage.getItem(scopedOriginKey)).not.toBeNull();
    expect(queryByRole(host, 'button', { name: '返回客户商机' })).toBeNull();

    // 工作区加载就绪，key 变化导致 QuotationPage 完整 unmount + 全新 mount，消费本账号本公司标记并保留「返回客户商机」
    bridge.workspace = makeWorkspace(state, { manageableCustomerIds: [customer.id] });
    await mountWithNav(<QuotationPage key={bridge.workspace.workspace?.id || 'cold'} />, { view: 'quotations', customerId: quoteTarget.customerId, section: quoteTarget.section });
    expect(getAllByRole(host, 'button', { name: '返回客户商机' }).length).toBeGreaterThanOrEqual(1);
    expect(host.querySelector('button.mist-back')?.textContent).toContain('返回客户商机');
    expect(queryByRole(host, 'button', { name: '返回开发案' })).toBeNull();
    expect(sessionStorage.getItem(scopedOriginKey)).toBeNull();
    expect(sessionStorage.getItem(foreignOriginKey)).not.toBeNull();
    sessionStorage.removeItem(foreignOriginKey);

    // 推进到第 2 步核查 sourceOptions：排除已取消开发案版本及其衍生产品，保留有效版本
    await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
    const sourceSelect = host.querySelector('[aria-label="条目1来源"]') as HTMLSelectElement;
    expect(sourceSelect).toBeTruthy();
    const sourceValues = [...sourceSelect.options].map(o => o.value);
    expect(sourceValues).toContain('v:' + activeVersion.id);
    expect(sourceValues).not.toContain('v:' + cancelledVersion.id);
    expect(sourceValues).not.toContain('p:' + productFromCancelled.id);
    expect(sourceSelect.value).toBe('v:' + activeVersion.id);

    // 点击左上角返回按钮 -> 精准回到客户商机页
    await act(async () => getByRole(host, 'button', { name: '返回客户商机' }).click());
    expect(go).toHaveBeenCalledWith('crm', customer.id, { customerId: customer.id, section: 'opportunities' });

    // 4a) 导航深度隔离校验：模拟 writeMistRoute 新导航浅拷贝旧 history.state 但递增 mistDepth，从开发案进同版本绝不串台
    go.mockReset();
    window.history.pushState({ ...window.history.state, mistDepth: 2 }, '', `/?view=quotations&customerId=${customer.id}&section=${encodeURIComponent(`version:${activeVersion.id}`)}`);
    await act(async () => root!.unmount());
    root = undefined;
    await mountWithNav(<QuotationPage key="dev-after-opp" />, { view: 'quotations', customerId: customer.id, section: `version:${activeVersion.id}` });
    const devBack = getByRole(host, 'button', { name: '返回开发案' });
    await act(async () => devBack.click());
    expect(go).toHaveBeenCalledWith('development/detail', activeDev.id, { versionId: activeVersion.id, customerId: customer.id });

    // 4b) 历史状态清空隔离校验：直接新开深链同样恢复「返回开发案」
    go.mockReset();
    window.history.replaceState({}, '', '/?view=quotations');
    await act(async () => root!.unmount());
    root = undefined;
    await mountWithNav(<QuotationPage key="dev-clean" />, { view: 'quotations', customerId: customer.id, section: `version:${activeVersion.id}` });
    expect(queryByRole(host, 'button', { name: '返回开发案' })).not.toBeNull();
    expect(queryByRole(host, 'button', { name: '返回客户商机' })).toBeNull();

    // 4c) 非商机入口（CustomerPage 顶栏及报价 Tab 空态「新建报价」）会清理当前账号本公司残留标记，不误显「返回客户商机」
    go.mockReset();
    state.market.quotations = state.market.quotations.filter(q => q.customerId !== customer.id);
    sessionStorage.setItem(scopedOriginKey, JSON.stringify({ kind: 'crm-opportunity', customerId: customer.id, section: 'new-for-customer' }));
    await act(async () => root!.unmount());
    root = undefined;
    await mountWithNav(<CustomerPage />, { view: 'crm', id: customer.id, customerId: customer.id, section: 'quotes' });
    const newQuoteButtons = getAllByRole(host, 'button', { name: '新建报价' });
    expect(newQuoteButtons.length).toBeGreaterThanOrEqual(2);
    // 顶栏「新建报价」清理残留
    await act(async () => newQuoteButtons[0].click());
    expect(sessionStorage.getItem(scopedOriginKey)).toBeNull();
    expect(go).toHaveBeenCalledWith('quotations', undefined, { customerId: customer.id, section: 'new-for-customer' });
    // 报价 Tab 空态「新建报价」同样清理残留，进入 QuotationPage 显示「返回客户档案」而非「返回客户商机」
    go.mockReset();
    sessionStorage.setItem(scopedOriginKey, JSON.stringify({ kind: 'crm-opportunity', customerId: customer.id, section: 'new-for-customer' }));
    await act(async () => newQuoteButtons[1].click());
    expect(sessionStorage.getItem(scopedOriginKey)).toBeNull();
    window.history.replaceState({}, '', '/?view=quotations');
    await act(async () => root!.unmount());
    root = undefined;
    await mountWithNav(<QuotationPage key="from-customer-profile" />, { view: 'quotations', customerId: customer.id, section: 'new-for-customer' });
    expect(queryByRole(host, 'button', { name: '返回客户档案' })).not.toBeNull();
    expect(queryByRole(host, 'button', { name: '返回客户商机' })).toBeNull();

    // 5) 显式 crm-version:<id> 深链也直接支持预填版本并返回客户商机页
    go.mockReset();
    await act(async () => root!.unmount());
    root = undefined;
    await mountWithNav(<QuotationPage />, { view: 'quotations', customerId: customer.id, section: `crm-version:${activeVersion.id}` });
    await act(async () => getByRole(host, 'button', { name: '返回客户商机' }).click());
    expect(go).toHaveBeenCalledWith('crm', customer.id, { customerId: customer.id, section: 'opportunities' });

    // 6) 直接深链指向已取消开发案版本时，不预填已取消版本进报价条目
    await act(async () => root!.unmount());
    root = undefined;
    await mountWithNav(<QuotationPage />, { view: 'quotations', customerId: customer.id, section: `version:${cancelledVersion.id}` });
    await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
    const cancelledSeedSelect = host.querySelector('[aria-label="条目1来源"]') as HTMLSelectElement;
    expect(cancelledSeedSelect.value).toBe('');
    expect([...cancelledSeedSelect.options].map(o => o.value)).not.toContain('v:' + cancelledVersion.id);
  });
});

describe('W39-3.2 Eliminate dead links in search, ⌘K command palette, and NotificationsPage', () => {
  it('excludes s.drafts from workspaceSearchRecords and SearchPage unless account has development write permission', async () => {
    state.devs = [{
      ...state.devs[0],
      id: 'dev-visible',
      code: 'DEV-VIS-01',
      name: '秋冬羊绒外套正式案',
      style: 'ST-VIS',
      customer: 'Nordic',
    }];
    state.drafts = [{
      id: 'draft-secret',
      updatedAt: '2026-10-16T00:00:00Z',
      values: { ...state.devs[0].values, name: '秋冬羊绒外套草稿', style: 'ST-DRAFT', customer: 'Nordic' },
    }];

    // 纯函数守卫：默认/无写权限不索引 drafts；有写权限且可访问 development 时索引
    const defaultRecords = workspaceSearchRecords(state, view => view === 'development');
    expect(defaultRecords.map(r => r.id)).toEqual(['dev-visible']);
    const readOnlyRecords = workspaceSearchRecords(state, view => view === 'development', { canCreateDevelopment: false });
    expect(readOnlyRecords.map(r => r.id)).toEqual(['dev-visible']);
    const writerRecords = workspaceSearchRecords(state, view => view === 'development', { canCreateDevelopment: true });
    expect(writerRecords.map(r => r.id)).toEqual(['dev-visible', 'draft-secret']);
    const noViewRecords = workspaceSearchRecords(state, () => false, { canCreateDevelopment: true });
    expect(noViewRecords).toEqual([]);

    // SearchPage：QC / 财务 / 只读账号（可看开发案，无 products:write）搜不到草稿
    bridge.session = makeSession({ id: 'qc-1', permissions: ['products:read', 'qc:read'] });
    bridge.workspace = makeWorkspace(state);
    await mountWithNav(<SearchPage />, { view: 'search', section: '秋冬羊绒外套' });
    expect(host.textContent).toContain('秋冬羊绒外套正式案');
    expect(host.textContent).not.toContain('秋冬羊绒外套草稿');

    // SearchPage：有 products:write 权限的业务员可搜到并打开草稿
    bridge.session = makeSession({ id: 'sales-1', permissions: ['products:read', 'products:write'] });
    await mountWithNav(<SearchPage />, { view: 'search', section: '秋冬羊绒外套' });
    expect(host.textContent).toContain('秋冬羊绒外套正式案');
    expect(host.textContent).toContain('秋冬羊绒外套草稿');
    await act(async () => getByRole(host, 'button', { name: '秋冬羊绒外套草稿' }).click());
    expect(go).toHaveBeenCalledWith('development/new', 'draft-secret', undefined);
  });

  it('hides 通知订阅 and banner 去设置 in NotificationsPage for non-company-admin accounts, and shows them for company admins', async () => {
    state.settings.notifications.qc = false;
    state.notifications = [
      { id: 'n-1', recipientIds: ['sales-1'], category: 'general', title: '新订单待核对', detail: '请查看订单', at: '2026-10-16T07:00:00Z', readAt: null, target: { view: 'orders/detail', id: 'o-1' } } as any,
    ];
    bridge.workspace = makeWorkspace(state);

    // 1) 非公司管理员（不能打开 system-settings 也不能打开 admin-panel）
    bridge.session = makeSession({
      id: 'sales-1',
      deniedViews: ['system-settings', 'admin-panel'],
    });
    await mountWithNav(<NotificationsPage />, { view: 'notifications' });
    expect(host.textContent).toContain('已关闭：QC 报告回传');
    expect(queryByRole(host, 'button', { name: '通知订阅' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '去设置' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '全部标为已读' })).not.toBeNull();

    // 2) 仅持 admin-panel 权限的公司管理员 -> 正常显示并跳转设置
    bridge.session = makeSession({
      id: 'admin-1',
      deniedViews: ['system-settings'],
    });
    await mountWithNav(<NotificationsPage />, { view: 'notifications' });
    expect(queryByRole(host, 'button', { name: '通知订阅' })).not.toBeNull();
    expect(queryByRole(host, 'button', { name: '去设置' })).not.toBeNull();
    await act(async () => getByRole(host, 'button', { name: '通知订阅' }).click());
    expect(go).toHaveBeenCalledWith('settings', undefined, { section: 'notify' });
    go.mockReset();
    await act(async () => getByRole(host, 'button', { name: '去设置' }).click());
    expect(go).toHaveBeenCalledWith('settings', undefined, { section: 'notify' });
  });

  it('hides company-only approvals/notifications in WorkspaceApp ⌘K for platform admins and hides drafts for accounts without products:write', async () => {
    state.devs = [{
      ...state.devs[0],
      id: 'dev-k1',
      code: 'DEV-K1',
      name: '命令面板正式开发案',
      style: 'ST-K1',
      customer: 'Nordic',
    }];
    state.drafts = [{
      id: 'draft-k1',
      updatedAt: '2026-10-16T00:00:00Z',
      values: { ...state.devs[0].values, name: '命令面板草稿开发案', style: 'ST-DK1', customer: 'Nordic' },
    }];

    const mountShell = async () => {
      if (root) await act(async () => root!.unmount());
      root = undefined;
      host?.remove();
      host = document.createElement('div');
      document.body.append(host);
      root = createRoot(host);
      await act(async () =>
        root!.render(
          <MistRoot>
            <ToastProvider>
              <WorkspaceApp theme="light" locale="zh-CN" toggleTheme={vi.fn()} />
            </ToastProvider>
          </MistRoot>,
        ),
      );
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
      });
      return getByRole(document.body, 'dialog', { name: '搜索' });
    };

    // 1) 平台运营管理员（platformOnly）：⌘K 不出现审批与放行、通知中心、使用手册
    bridge.session = makeSession({
      id: 'plat-1',
      displayName: '平台运营',
      roles: [],
      roleIds: [],
      permissions: [],
      platformRole: 'platform_admin',
    });
    bridge.workspace = { ...makeWorkspace(state), state: null, workspace: null };
    let palette = await mountShell();
    expect(palette.textContent).not.toContain('审批与放行');
    expect(palette.textContent).not.toContain('通知中心');
    expect(palette.textContent).not.toContain('使用手册与岗位上手');

    // 2) 平台进入公司管理（platformCompany）：⌘K 同样隐藏公司业务专属审批与通知
    bridge.session = makeSession({
      id: 'plat-1',
      displayName: '平台支持',
      roles: ['admin'],
      roleIds: ['role-support'],
      permissions: ['users:read'],
      platformRole: 'platform_admin',
      platformCompany: { companyId: 'comp-1', companyName: '受支持公司' },
    });
    bridge.workspace = makeWorkspace(state);
    palette = await mountShell();
    expect(palette.textContent).not.toContain('审批与放行');
    expect(palette.textContent).not.toContain('通知中心');
    expect(palette.textContent).not.toContain('使用手册与岗位上手');

    // 3) 公司只读/QC 员工（无 products:write）：⌘K 显示审批与放行、通知中心和正式开发案，但绝不索引草稿
    bridge.session = makeSession({
      id: 'qc-user',
      displayName: '质检员',
      permissions: ['products:read', 'qc:read'],
    });
    bridge.workspace = makeWorkspace(state);
    palette = await mountShell();
    expect(palette.textContent).toContain('审批与放行');
    expect(palette.textContent).toContain('通知中心');
    expect(palette.textContent).toContain('命令面板正式开发案');
    expect(palette.textContent).not.toContain('命令面板草稿开发案');

    // 4) 公司业务员（持 products:write）：⌘K 正常显示草稿
    bridge.session = makeSession({
      id: 'sales-user',
      displayName: '业务员',
      permissions: ['products:read', 'products:write'],
    });
    bridge.workspace = makeWorkspace(state);
    palette = await mountShell();
    expect(palette.textContent).toContain('命令面板正式开发案');
    expect(palette.textContent).toContain('命令面板草稿开发案');
  });
});
