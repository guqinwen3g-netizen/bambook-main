// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByLabelText, getByRole, getByText, queryByText } from '@testing-library/dom';
import { View } from '../../../../types';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  perms: new Set<string>(['*']),
  views: new Set<string>(),
  user: { id: 'u-1', displayName: '测试员', email: 'u1@demo.local', companyId: 'co-1' } as any,
  state: null as MistState | null,
  workspace: {
    id: 'ws-bm1',
    name: '演示公司',
    revision: 12,
    ownerId: 'owner-1',
    access: { role: 'member', canManageCompany: true, canManageMembers: true, companyLibrary: true, hidden: [] as any[] },
  } as any,
  route: { view: 'samples', section: 'requests' as string | undefined, id: undefined as string | undefined, customerId: undefined as string | undefined } as any,
  go: vi.fn(),
  run: vi.fn(async () => ({ revision: 14, result: { id: 'new-1' } })),
  uploadFile: vi.fn(async (file: File) => {
    mocks.workspace = { ...mocks.workspace, revision: (mocks.workspace.revision ?? 0) + 1 };
    const f = { id: `file-up-${mocks.workspace.revision}`, name: file.name, mime: file.type || 'application/pdf', size: file.size || 12, uploadedAt: '2026-12-30T10:00:00.000Z', uploadedBy: '测试员' };
    if (mocks.state) mocks.state.files = [...mocks.state.files, f as any];
    return f;
  }),
  orgApi: {
    listAccounts: vi.fn(),
    listRoles: vi.fn(),
    listPermissions: vi.fn(),
    teams: vi.fn(),
    createAccount: vi.fn(),
    updateAccount: vi.fn(),
    setRoles: vi.fn(),
    saveAccountAssignment: vi.fn(),
    updateDepartment: vi.fn(),
    addMember: vi.fn(),
    removeMember: vi.fn(),
    approve: vi.fn(),
    disable: vi.fn(),
    enable: vi.fn(),
    reject: vi.fn(),
    resetPassword: vi.fn(),
    auditLogs: vi.fn(),
    exportAuditLogs: vi.fn(),
  },
}));

vi.mock('../runtime/auth', async () => {
  const actual = await vi.importActual<typeof import('../runtime/auth')>('../runtime/auth');
  const session = () => ({
    status: 'authenticated' as const,
    sessionKey: 'bm1-session',
    localMode: false,
    user: mocks.user,
    hasPermission: (...scopes: string[]) => mocks.perms.has('*') || scopes.some(s => mocks.perms.has(s)),
    hasRole: () => true,
    canAccessView: (v: View) => mocks.views.size === 0 || mocks.views.has(String(v)),
    refresh: vi.fn(async () => undefined),
  });
  return { ...actual, useMistSession: session, useOptionalMistSession: session };
});

vi.mock('../runtime/workspace', () => {
  const ws = () => ({
    state: mocks.state,
    workspace: mocks.workspace,
    loading: false,
    saving: false,
    pending: null,
    pendingCreate: null,
    error: '',
    refresh: vi.fn(async () => undefined),
    recover: vi.fn(async () => undefined),
    dismissError: vi.fn(),
    run: mocks.run,
    readFile: vi.fn(),
    uploadFile: mocks.uploadFile,
    downloadFile: vi.fn(),
    changeMember: vi.fn(async () => undefined),
  });
  return { useMistWorkspace: ws, useOptionalMistWorkspace: ws };
});

vi.mock('../runtime/organization', async orig => ({
  ...(await orig<typeof import('../runtime/organization')>()),
  organizationApi: mocks.orgApi,
}));

vi.mock('../nav', async () => {
  const actual = await vi.importActual<typeof import('../nav')>('../nav');
  return {
    ...actual,
    useNav: () => ({
      route: mocks.route,
      go: mocks.go,
      theme: 'light' as const,
      setTheme: vi.fn(),
      search: '',
      setSearch: vi.fn(),
      openDetail: vi.fn(),
      closeDetail: vi.fn(),
    }),
  };
});

vi.mock('../runtime/businessClock', async () => {
  const actual = await vi.importActual<typeof import('../runtime/businessClock')>('../runtime/businessClock');
  return { ...actual, businessNow: () => new Date('2026-12-30T10:00:00+08:00') };
});

import { SampleRequests } from './modules/SampleRequests';
import { AdminAccounts } from './modules/AdminAccounts';
import { OrderSourceDialog, convertibleQuotations } from './OrderSourceDialog';
import { QuotationFeedbackPage } from './modules/QuotationFeedbackPage';
import { QuotationHistoryPage } from './modules/QuotationHistoryPage';
import { RelationWorkbench } from './modules/RelationsPage';
import { OrderActualCostPanel } from './modules/OrderActualCostPanel';
import { MemberHandover } from './MemberHandover';
import { DevSampleFormsCard } from './DevSampleForms';
import { QuotationEditor } from './modules/QuotationModulePage';

const NOW = '2026-12-30T10:00:00.000Z';

function makeDemoState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `bm1-${++seq}`, actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };
  return createMistState(ctx, 'demo');
}

const roots: Array<{ unmount: () => void; container: HTMLElement }> = [];
function mount(node: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<MistRoot><ToastProvider>{node}</ToastProvider></MistRoot>);
  });
  const handle = {
    container,
    rerender: (next: React.ReactElement) => {
      act(() => { root.render(<MistRoot><ToastProvider>{next}</ToastProvider></MistRoot>); });
    },
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
  roots.push(handle);
  return handle;
}

beforeEach(() => {
  mocks.perms = new Set(['*']);
  mocks.views = new Set();
  mocks.user = { id: 'u-1', displayName: '测试员', email: 'u1@demo.local', companyId: 'co-1' };
  mocks.state = makeDemoState();
  mocks.workspace = {
    id: 'ws-bm1',
    name: '演示公司',
    revision: 12,
    ownerId: 'owner-1',
    access: { role: 'member', canManageCompany: true, canManageMembers: true, companyLibrary: true, hidden: [] },
  };
  mocks.route = { view: 'samples', section: 'requests', id: undefined, customerId: undefined };
  mocks.go.mockReset();
  mocks.run.mockReset().mockResolvedValue({ revision: 14, result: { id: 'new-1' } });
  mocks.uploadFile.mockClear();
  Object.values(mocks.orgApi).forEach(fn => fn.mockReset());
});

afterEach(() => {
  while (roots.length) roots.pop()!.unmount();
  document.body.innerHTML = '';
});

describe('Wave BM1: SampleRequests self-upload lock, AdminAccounts dept-head sync, OrderSourceDialog filtering, QuotationFeedback/History/Module guards, RelationsPage, OrderActualCostPanel, MemberHandover & DevSampleForms', () => {
  it('BM1-01 [P0]: SampleRequests invoice dialog advances locked expectedRevision on self file upload, yet keeps original revision on concurrent write', async () => {
    const s = mocks.state!;
    const req = {
      id: 'sr-bm1-1',
      code: 'SR-BM1-001',
      customerId: s.customers[0].id,
      customer: s.customers[0].name,
      description: '羊毛斜纹样布',
      quantity: 2,
      unit: '米',
      recipient: '收件人',
      address: '上海',
      neededBy: '2027-01-10',
      note: '',
      state: 'sent',
      requesterId: 'u-1',
      requester: '测试员',
      createdAt: NOW,
      updatedAt: NOW,
      shipments: [{ id: 'd1', sampleId: 's1', sampleCode: 'SP-1', quantity: 2, unit: '米', at: NOW, actor: '测试员' }],
      fee: { amount: 120, currency: 'USD' },
    };
    s.sampleRequests = [req as any];
    mocks.route = { view: 'samples', section: 'requests', id: req.id };
    mocks.workspace = { ...mocks.workspace, revision: 12 };

    const mounted = mount(<SampleRequests />);
    const openBtn = getByRole(document.body, 'button', { name: /开具样品费/ });
    await act(async () => { fireEvent.click(openBtn); });

    // Self file upload bumps revision 12 -> 13 and notifies onFilesUploaded(1)
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(fileInput).toBeTruthy();
    const f = new File(['hello'], 'confirm.pdf', { type: 'application/pdf' });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [f] } });
    });
    mounted.rerender(<SampleRequests />);

    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    const numberInput = getByLabelText(dialog, '发票编号') as HTMLInputElement;
    await act(async () => { fireEvent.change(numberInput, { target: { value: 'INV-SR-01' } }); });
    const dueInput = dialog.querySelector<HTMLInputElement>('input[type="date"]')!;
    await act(async () => { fireEvent.change(dueInput, { target: { value: '2027-01-20' } }); });
    const submitBtn = [...dialog.querySelectorAll('button')].find(b => b.textContent?.trim() === '开票')!;
    await act(async () => { fireEvent.click(submitBtn); });

    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'sample.request.invoice' }),
      { expectedRevision: 13 },
    );

    // Concurrent external write case: open at rev 20, external bump to 21, then upload (+1 -> 22 != 20+1) => preserves 20!
    mocks.run.mockClear();
    mocks.workspace = { ...mocks.workspace, revision: 20 };
    mounted.rerender(<SampleRequests />);
    await act(async () => { fireEvent.click(getByRole(document.body, 'button', { name: /开具样品费/ })); });
    mocks.workspace = { ...mocks.workspace, revision: 21 }; // simulated concurrent external write
    mounted.rerender(<SampleRequests />);
    const fileInput2 = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => { fireEvent.change(fileInput2, { target: { files: [new File(['x'], 'c2.pdf', { type: 'application/pdf' })] } }); });
    mounted.rerender(<SampleRequests />);
    const dialog2 = document.querySelector('[role="dialog"]') as HTMLElement;
    const numberInput2 = getByLabelText(dialog2, '发票编号') as HTMLInputElement;
    await act(async () => { fireEvent.change(numberInput2, { target: { value: 'INV-SR-02' } }); });
    const dueInput2 = dialog2.querySelector<HTMLInputElement>('input[type="date"]')!;
    await act(async () => { fireEvent.change(dueInput2, { target: { value: '2027-01-22' } }); });
    const submitBtn2 = [...dialog2.querySelectorAll('button')].find(b => b.textContent?.trim() === '开票')!;
    await act(async () => { fireEvent.click(submitBtn2); });

    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'sample.request.invoice' }),
      { expectedRevision: 20 },
    );
  });

  it('BM1-02 [P1]: AdminAccounts hides dept-head checkbox without hr:write and refreshes departments after saveAccountAssignment to avoid stale 409 & restore demoted headship', async () => {
    const d1 = { id: 'd1', name: '面料部', parentId: 'root', headId: 'head-u1', updatedAt: '2026-12-29T00:00:00Z' };
    const d2 = { id: 'd2', name: '成衣部', parentId: 'root', headId: null, updatedAt: '2026-12-29T00:00:00Z' };
    const userRow = { id: 'head-u1', displayName: '张主管', email: 'h1@demo.local', status: 'active', departmentId: 'd1', department: '面料部', roleIds: ['role-sales@co-1'] };
    const roles = [
      { id: 'role-sales@co-1', name: '业务员', permissions: [], isSystem: true },
      { id: 'role-finance@co-1', name: '财务', permissions: [], isSystem: true },
    ];
    mocks.orgApi.listAccounts.mockResolvedValue({ users: [userRow], departments: [{ id: 'root', name: '公司', parentId: null }, d1, d2] });
    mocks.orgApi.listRoles.mockResolvedValue({ roles });
    mocks.orgApi.teams.mockResolvedValue({ teams: [] });
    mocks.orgApi.saveAccountAssignment.mockResolvedValue({});
    mocks.orgApi.updateDepartment.mockResolvedValue({});

    // Case 1: users:admin WITHOUT hr:write -> checkbox hidden, updateDepartment never called
    mocks.perms = new Set(['users:admin']);
    const m1 = mount(<AdminAccounts />);
    await act(async () => { await Promise.resolve(); });
    const row1 = [...m1.container.querySelectorAll<HTMLElement>('[role="row"]')].find(el => el.textContent?.includes('张主管'))!;
    await act(async () => { row1.click(); });
    const editBtn1 = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '修改资料与岗位')!;
    await act(async () => { editBtn1.click(); });
    expect(document.body.textContent).not.toContain('设为「面料部」部门主管');
    m1.unmount();

    // Case 2: users:admin + hr:write, move d1 -> d2 and check head for d2; backend clears d1 in saveAccountAssignment
    mocks.perms = new Set(['users:admin', 'hr:write']);
    mocks.orgApi.listAccounts
      .mockResolvedValueOnce({ users: [userRow], departments: [{ id: 'root', name: '公司', parentId: null }, d1, d2] })
      .mockResolvedValueOnce({
        users: [{ ...userRow, departmentId: 'd2' }],
        departments: [
          { id: 'root', name: '公司', parentId: null },
          { ...d1, headId: null, updatedAt: '2026-12-30T01:00:00Z' },
          { ...d2, headId: null, updatedAt: '2026-12-30T01:00:00Z' },
        ],
      })
      .mockResolvedValue({ users: [{ ...userRow, departmentId: 'd2' }], departments: [{ id: 'root', name: '公司', parentId: null }, { ...d1, headId: null }, { ...d2, headId: 'head-u1' }] });
    const m2 = mount(<AdminAccounts />);
    await act(async () => { await Promise.resolve(); });
    const row2 = [...m2.container.querySelectorAll<HTMLElement>('[role="row"]')].find(el => el.textContent?.includes('张主管'))!;
    await act(async () => { row2.click(); });
    await act(async () => { [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '修改资料与岗位')!.click(); });
    const deptSelect = document.querySelector<HTMLSelectElement>('select[aria-label="任职部门"]')!;
    await act(async () => { fireEvent.change(deptSelect, { target: { value: 'd2' } }); });
    const headCheckbox = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(cb => cb.closest('label')?.textContent?.includes('部门主管'))!;
    await act(async () => { fireEvent.click(headCheckbox); });
    await act(async () => { [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '保存')!.click(); });

    expect(mocks.orgApi.updateDepartment).toHaveBeenCalledTimes(1);
    expect(mocks.orgApi.updateDepartment).toHaveBeenCalledWith('d2', {
      headId: 'head-u1',
      expectedHeadId: null,
      expectedUpdatedAt: '2026-12-30T01:00:00Z',
    });
    m2.unmount();

    // Case 3 (BM-A1): editing ONLY displayName on a dept head with unchanged roleId must NOT trigger listAccounts/updateDepartment even if another admin demoted them concurrently
    mocks.orgApi.updateDepartment.mockReset().mockResolvedValue({});
    mocks.orgApi.listAccounts.mockReset()
      .mockResolvedValueOnce({ users: [{ ...userRow, roles: ['业务员'] }], departments: [{ id: 'root', name: '公司', parentId: null }, d1, d2] })
      .mockResolvedValue({ users: [{ ...userRow, displayName: '张主管改名', roles: ['业务员'] }], departments: [{ id: 'root', name: '公司', parentId: null }, { ...d1, headId: null, updatedAt: '2026-12-30T02:00:00Z' }, d2] });
    const m3 = mount(<AdminAccounts />);
    await act(async () => { await Promise.resolve(); });
    const row3 = [...m3.container.querySelectorAll<HTMLElement>('[role="row"]')].find(el => el.textContent?.includes('张主管'))!;
    await act(async () => { row3.click(); });
    await act(async () => { [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '修改资料与岗位')!.click(); });
    const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="姓名"]')!;
    await act(async () => { fireEvent.change(nameInput, { target: { value: '张主管改名' } }); });
    await act(async () => { [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '保存')!.click(); });
    expect(mocks.orgApi.updateDepartment).not.toHaveBeenCalled();
  });

  it('BM1-03 [P1]: OrderSourceDialog filters superseded/archived/held quotations and unapproved or cross-customer source products', async () => {
    const s = mocks.state!;
    const cOk = s.customers[0];
    const cArch = { ...structuredClone(cOk), id: 'cust-arch', code: 'C-ARCH', name: '停用客户' };
    const cHeld = { ...structuredClone(cOk), id: 'cust-held', code: 'C-HELD', name: '冻结客户' };
    s.customers.push(cArch as any, cHeld as any);
    s.market.relations.push(
      { id: 'rel-arch', name: cArch.name, category: 'Customer', customerId: cArch.id, supplierId: '', status: 'archived', aliases: [], contacts: [], fileIds: [] } as any,
      { id: 'rel-held', name: cHeld.name, category: 'Customer', customerId: cHeld.id, supplierId: '', status: 'active', hold: { reason: '信用暂缓', at: NOW, actor: '管理员' }, aliases: [], contacts: [], fileIds: [] } as any,
    );
    const baseQ = structuredClone(s.market.quotations[0]);
    const mkLine = (id: string) => ({ id, name: '成衣款', style: 'G1', qty: '100', unit: '件', price: '10', amount: '1000', cost: '6', costBasis: 'verified' });
    const qOld = { ...baseQ, id: 'q-old', rootId: 'q-old', revision: 1, code: 'QT-OLD', customerId: cOk.id, status: 'Accepted', lines: [mkLine('l-old')] };
    const qNew = { ...baseQ, id: 'q-new', rootId: 'q-old', previousId: 'q-old', revision: 2, code: 'QT-NEW', customerId: cOk.id, status: 'Draft', lines: [mkLine('l-new')] };
    const qArch = { ...baseQ, id: 'q-arch', rootId: 'q-arch', revision: 1, code: 'QT-ARCH', customerId: cArch.id, status: 'Accepted', lines: [mkLine('l-arch')] };
    const qHeld = { ...baseQ, id: 'q-held', rootId: 'q-held', revision: 1, code: 'QT-HELD', customerId: cHeld.id, status: 'Accepted', lines: [mkLine('l-held')] };
    const qGood = { ...baseQ, id: 'q-good', rootId: 'q-good', revision: 1, code: 'QT-GOOD', customerId: cOk.id, status: 'Accepted', lines: [mkLine('l-good')] };
    const qVoidNew = { ...baseQ, id: 'q-void-new', rootId: 'q-good', previousId: 'q-good', revision: 2, code: 'QT-GOOD-V2', customerId: cOk.id, status: 'Voided', lines: [mkLine('l-vn')] };
    s.market.quotations = [qOld, qNew, qArch, qHeld, qGood, qVoidNew] as any;

    const conv = convertibleQuotations(s, 'garment');
    expect(conv.map(q => q.id)).toEqual(['q-good']);

    // Product filtering: unapproved version excluded, approved version included globally, cross-customer excluded when customerId set
    const devA = { id: 'dev-bm1-a', code: 'DEV-A', customerId: cOk.id, values: { businessType: 'garment' }, status: 'active' };
    const vUnapproved = { id: 'ver-unapp', devId: devA.id, label: 'V1', confirmations: [{ result: 'needs_adjustment', at: NOW }] };
    const vApproved = { id: 'ver-app', devId: devA.id, label: 'V2', confirmations: [{ result: 'approved', at: NOW }] };
    s.devs.push(devA as any);
    s.versions.push(vUnapproved as any, vApproved as any);
    s.market.products = [
      { id: 'prod-bad', code: 'P-BAD', sku: 'P-BAD', name: '未认可产品', category: 'garment', status: 'active', sourceDevId: devA.id, sourceVersionId: vUnapproved.id } as any,
      { id: 'prod-ok', code: 'P-OK', sku: 'P-OK', name: '已认可产品', category: 'garment', status: 'active', sourceDevId: devA.id, sourceVersionId: vApproved.id } as any,
    ];

    const mGlobal = mount(<OrderSourceDialog open onClose={() => {}} type="garment" canWrite />);
    await act(async () => { fireEvent.click(getByText(document.body, '从产品档案复购')); });
    expect(document.body.textContent).toContain('已认可产品');
    expect(document.body.textContent).not.toContain('未认可产品');
    mGlobal.unmount();

    const mOtherCust = mount(<OrderSourceDialog open onClose={() => {}} type="garment" customerId="other-cust" canWrite />);
    await act(async () => { fireEvent.click(getByText(document.body, '从产品档案复购')); });
    expect(document.body.textContent).not.toContain('已认可产品');
  });

  it('BM1-04 [P1]: QuotationFeedbackPage freezes Voided quotes and hides revise action when customer is archived/held or newer revision exists', () => {
    const s = mocks.state!;
    const q = s.market.quotations[0];
    q.status = 'Voided';
    q.feedback = [{
      id: 'fb-v1', quotationId: q.id, createdAt: NOW, actor: '测试员', actorId: 'u-1',
      input: { kind: 'price_pushback', date: '2026-12-28', reasonSource: 'customer', reasons: ['price_high'], evidence: '客户觉得贵', lines: [] },
      target: { code: q.code, lines: q.lines }, files: [],
    } as any];
    mocks.route = { view: 'quotations', id: q.id, section: 'feedback-new' };
    const m1 = mount(<QuotationFeedbackPage />);
    expect(document.body.textContent).toContain('报价已作废');
    expect(document.body.textContent).toContain('本版本不可追加反馈');
    m1.unmount();

    // Sent quote with held customer -> no "由此修订新版" button on feedback record
    q.status = 'Sent';
    s.market.relations.push({ id: 'rel-q-held', name: '冻结', category: 'Customer', customerId: q.customerId, supplierId: '', status: 'active', hold: { reason: '暂缓', at: NOW, actor: '管理员' }, aliases: [], contacts: [], fileIds: [] } as any);
    mocks.route = { view: 'quotations', id: q.id, section: 'feedback' };
    mount(<QuotationFeedbackPage />);
    expect(queryByText(document.body, /由此修订新版|按此反馈修订新版/)).toBeNull();
  });

  it('BM1-05 [P1]: QuotationHistoryPage hides costing strategyBasis without sensitive:profit and shows it with sensitive:profit', async () => {
    const s = mocks.state!;
    const q = s.market.quotations[0];
    q.status = 'Sent';
    const line = q.lines[0];
    const secretStrategy = '内部秘密加价策略_BM1_SECRET_38%';
    const histLine = { ...structuredClone(line), id: 'ql-hist-bm1' };
    const qHist = {
      ...structuredClone(q),
      id: 'q-hist-bm1',
      code: 'QT-HIST-BM1',
      status: 'Sent',
      createdAt: '2026-11-01T10:00:00.000Z',
      lines: [histLine],
      costingSnapshots: [{
        id: 'cs-bm1-1',
        quotationId: 'q-hist-bm1',
        lineId: 'ql-hist-bm1',
        createdAt: '2026-11-01T10:00:00.000Z',
        actor: '测试员',
        modelVersion: 'v1',
        appliedPrice: false,
        target: {
          customerId: q.customerId,
          currency: q.currency,
          deliveryTerms: q.deliveryTerms,
          paymentTerms: q.paymentTerms,
          validUntil: q.validUntil,
          line: structuredClone(histLine),
        },
        input: { currency: q.currency, unit: line.unit, basis: '工厂实报', sourceDate: '2026-10-20', sourceValidUntil: '2026-12-20', sourceTerms: 'FOB', strategyBasis: secretStrategy },
        result: { cost: histLine.cost, approvalCost: histLine.cost, proposedPrice: histLine.price },
      }],
    };
    s.market.quotations.push(qHist as any);
    mocks.route = { view: 'quotations', id: q.id, section: `history:${line.id}` };

    mocks.perms = new Set(['quotations:read', 'sensitive:cost']);
    const mNoProfit = mount(<QuotationHistoryPage />);
    const histRow1 = [...document.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('QT-HIST-BM1'))!;
    await act(async () => { fireEvent.click(histRow1); });
    expect(document.body.textContent).not.toContain(secretStrategy);
    expect(document.body.textContent).toContain('策略：已隐藏');
    mNoProfit.unmount();

    mocks.perms = new Set(['quotations:read', 'sensitive:cost', 'sensitive:profit']);
    mount(<QuotationHistoryPage />);
    const histRow2 = [...document.querySelectorAll<HTMLElement>('[role="row"]')].find(r => r.textContent?.includes('QT-HIST-BM1'))!;
    await act(async () => { fireEvent.click(histRow2); });
    expect(document.body.textContent).toContain(secretStrategy);
  });

  it('BM1-06 [P1]: RelationsPage excludes paused/held suppliers from linkable list and blocks linking customer on paused supplier', async () => {
    const s = mocks.state!;
    const cust = s.customers[0];
    const supActive = { ...structuredClone(s.market.suppliers[0]), id: 'sup-ok', code: 'S-OK', name: '正常供应商', status: 'active' };
    const supPaused = { ...structuredClone(s.market.suppliers[0]), id: 'sup-paused', code: 'S-PAUSE', name: '暂停供应商', status: 'paused', statusReason: '质量整改' };
    s.market.suppliers = [supActive as any, supPaused as any];
    const custRel = { id: 'rel-c1', name: cust.name, category: 'Customer', customerId: cust.id, supplierId: '', status: 'active', aliases: [], contacts: [], fileIds: [] };
    const supPausedRel = { id: 'rel-sp', name: supPaused.name, category: 'Supplier', customerId: '', supplierId: supPaused.id, status: 'active', aliases: [], contacts: [], fileIds: [] };
    s.market.relations = [custRel as any, supPausedRel as any];

    mocks.route = { view: 'relations', id: custRel.id, detail: 'full' };
    const m1 = mount(<RelationWorkbench attachments={() => null} history={() => null} />);
    await act(async () => { fireEvent.click(getByText(document.body, '关联供应商身份')); });
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.textContent).toContain('正常供应商');
    expect(dialog.textContent).not.toContain('暂停供应商');
    m1.unmount();

    mocks.route = { view: 'relations', id: supPausedRel.id, detail: 'full' };
    const m2 = mount(<RelationWorkbench attachments={() => null} history={() => null} />);
    const linkCustBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('关联客户身份')) as HTMLButtonElement;
    expect(linkCustBtn.disabled).toBe(true);
    m2.unmount();

    // BM-A2: active supplier relation linking customer must filter customers by manageableCustomerIds
    const custOther = { ...structuredClone(cust), id: 'cust-out-of-scope', code: 'C-OUT', name: '范围外客户' };
    s.customers = [cust, custOther as any];
    const supActiveRel = { id: 'rel-sa', name: supActive.name, category: 'Supplier', customerId: '', supplierId: supActive.id, status: 'active', aliases: [], contacts: [], fileIds: [] };
    s.market.relations = [custRel as any, supActiveRel as any];
    mocks.workspace = { ...mocks.workspace, access: { ...mocks.workspace.access, manageableCustomerIds: [cust.id] } };
    mocks.route = { view: 'relations', id: supActiveRel.id, detail: 'full' };
    mount(<RelationWorkbench attachments={() => null} history={() => null} />);
    await act(async () => { fireEvent.click(getByText(document.body, '关联客户身份')); });
    const linkDialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(linkDialog.textContent).toContain(cust.name);
    expect(linkDialog.textContent).not.toContain('范围外客户');
  });

  it('BM1-07 [P1]: OrderActualCostPanel blocks payable conversion on cancelled shipment / terminated order, disables tax on USD, and validates due >= expense.date', async () => {
    const s = mocks.state!;
    const order = s.orders[0];
    order.governance = { ...(order.governance || ({} as any)), status: 'approved' } as any;
    const termOrder = { ...structuredClone(order), id: 'ord-term', code: 'SO-TERM', governance: { ...(order.governance as any), status: 'cancelled' } };
    s.orders.push(termOrder as any);
    const sup = s.market.suppliers[0];
    sup.status = 'active';
    const expActive = {
      id: 'exp-usd-1', code: 'EXP-01', category: 'freight', vendor: sup.name, ref: 'INV-1',
      date: '2026-12-20', currency: 'USD', amount: 500, scope: 'orders', basis: 'equal',
      shares: [{ orderId: order.id, orderCode: order.code, amount: 500 }],
    };
    const expTerm = {
      id: 'exp-term-1', code: 'EXP-02', category: 'freight', vendor: sup.name, ref: 'INV-2',
      date: '2026-12-20', currency: 'USD', amount: 300, scope: 'orders', basis: 'equal',
      shares: [{ orderId: termOrder.id, orderCode: termOrder.code, amount: 300 }],
    };
    s.orderCosts = { expenses: [expActive as any, expTerm as any] };
    const runSpy = vi.fn(async () => ({ revision: 15, result: {} }));

    mount(<OrderActualCostPanel state={s} asOf="2026-12-30" canWrite busy={false} run={runSpy as any} materialCostBasis={[]} claimCostBasis={[]} />);
    const btnTerm = document.querySelector<HTMLButtonElement>('button[aria-label="转应付 EXP-02"]')!;
    expect(btnTerm.disabled).toBe(true);
    expect(btnTerm.title).toContain('分摊订单已终止');

    const btnOk = document.querySelector<HTMLButtonElement>('button[aria-label="转应付 EXP-01"]')!;
    expect(btnOk.disabled).toBe(false);
    await act(async () => { fireEvent.click(btnOk); });

    const taxInput = getByLabelText(document.body, '税额') as HTMLInputElement;
    expect(taxInput.disabled).toBe(true);
    expect(document.body.textContent).toContain('仅人民币费用可登记增值税税额');

    const dueInput = getByLabelText(document.body, '付款到期日') as HTMLInputElement;
    expect(dueInput.min).toBe('2026-12-20');
    await act(async () => { fireEvent.change(dueInput, { target: { value: '2026-12-10' } }); });
    expect(document.body.textContent).toContain('付款到期日不能早于费用日期');
    const dialogSubmit = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.trim() === '转应付')!;
    expect(dialogSubmit.disabled).toBe(true);

    await act(async () => { fireEvent.change(dueInput, { target: { value: '2026-12-28' } }); });
    expect(dialogSubmit.disabled).toBe(false);
    await act(async () => { fireEvent.click(dialogSubmit); });
    expect(runSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'cost.expense.payable', payload: expect.objectContaining({ id: 'exp-usd-1', taxAmount: '' }) }),
      expect.anything(),
    );
  });

  it('BM1-08 [P2]: MemberHandover excludes personal/supervision/removed-mailbox tasks and inaccessible private email tasks', async () => {
    const s = mocks.state!;
    s.customers = []; s.orders = []; s.devs = []; s.fabrics = []; s.crm = { opportunities: [] } as any;
    s.market.suppliers = []; s.market.leads = []; s.platform.risks = []; s.platform.fabricCostSnapshots = [];
    s.sampleRequests = []; s.fulfillment.shippingPlans = []; s.fulfillment.qcTasks = [];
    s.email = {
      accounts: [
        { id: 'acc-rem', kind: 'personal', ownerId: 'u-only-private', removed: true } as any,
        { id: 'acc-priv', kind: 'personal', ownerId: 'u-priv-mail', removed: false } as any,
      ],
      messages: [
        { id: 'msg-rem', accountId: 'acc-rem' } as any,
        { id: 'msg-priv', accountId: 'acc-priv' } as any,
      ],
    } as any;
    s.tasks = [
      { id: 't1', title: '私人备忘', due: '', done: false, kind: 'personal', assigneeIds: ['u-only-private'] } as any,
      { id: 't2', title: '督办', due: '', done: false, kind: 'supervision', assigneeIds: ['u-only-private'] } as any,
      { id: 't3', title: '已删邮箱待办', due: '', done: false, kind: 'email', target: { view: 'emails', id: 'msg-rem' }, assigneeIds: ['u-only-private'] } as any,
      { id: 't4', title: '私密邮箱待办', due: '', done: false, kind: 'email', target: { view: 'emails', id: 'msg-priv' }, assigneeIds: ['u-priv-mail'] } as any,
    ];
    const directory = [
      { id: 'u-only-private', name: '仅私密待办员', groups: ['garment'] as any },
      { id: 'u-priv-mail', name: '私密邮箱员', groups: ['garment'] as any },
      { id: 'u-target', name: '接手人', groups: ['garment'] as any },
    ];

    mount(<MemberHandover state={s} directory={directory} busy={false} />);
    const fromSelect = getByLabelText(document.body, '交接原负责人') as HTMLSelectElement;
    expect(fromSelect.textContent).not.toContain('仅私密待办员');
    expect(fromSelect.textContent).toContain('私密邮箱员');

    await act(async () => { fireEvent.change(fromSelect, { target: { value: 'u-priv-mail' } }); });
    const toSelect = getByLabelText(document.body, '交接新负责人') as HTMLSelectElement;
    await act(async () => { fireEvent.change(toSelect, { target: { value: 'u-target' } }); });
    expect(document.body.textContent).toContain('该账号名下没有负责对象或未完成待办');
  });

  it('BM1-09 [P2]: DevSampleForms disables fee backfill button when dev.billing.request is already in progress', () => {
    const s = mocks.state!;
    const dev = { ...structuredClone(s.devs[0]), billing: { request: { id: 'req-1', status: 'pending' } } } as any;
    const version = {
      ...structuredClone(s.versions.find(v => v.devId === dev.id) || s.versions[0]),
      devId: dev.id,
      dispatches: [{ id: 'disp-1', sampleId: 'sp-1', sampleCode: 'SP-1', form: '头样', quantity: 1, unit: '件', recipient: '客户', at: NOW }],
    } as any;
    mount(<DevSampleFormsCard state={s} dev={dev} version={version} disabled={false} pending={false} canWrite run={mocks.run as any} />);
    const feeBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '补登费用') as HTMLButtonElement;
    expect(feeBtn.disabled).toBe(true);
    expect(feeBtn.title).toContain('原费用申请处理中');
  });

  it('BM1-10 [P2]: QuotationEditor disables customer selector when editing a revised quotation (existing.previousId)', () => {
    const s = mocks.state!;
    const existing = { ...structuredClone(s.market.quotations[0]), status: 'Draft', previousId: 'q-prev-1', revision: 2 } as any;
    mount(<QuotationEditor existing={existing} onClose={() => {}} />);
    const customerSelect = getByLabelText(document.body, '客户') as HTMLSelectElement;
    expect(customerSelect.disabled).toBe(true);
  });
});
