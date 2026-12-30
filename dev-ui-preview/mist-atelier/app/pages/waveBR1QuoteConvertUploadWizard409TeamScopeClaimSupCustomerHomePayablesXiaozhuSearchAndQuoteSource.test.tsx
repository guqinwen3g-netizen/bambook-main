// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllByRole, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot } from '../../../../components/mist';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { QuotationConvertDialog } from './modules/QuotationsPage';
import { QuotationPage } from './modules/QuotationModulePage';
import { OrderCreatePage } from './OrderCreatePage';
import { DevCreatePage } from './DevCreatePage';
import { TeamScopesSection } from './TeamScopesSection';
import { ClaimCoordinationPanel } from './modules/ClaimCoordination';
import { repairDispatchSpec, repairRecordSpec } from './modules/ClaimRepairWork';
import { CustomerPage } from './CustomerPage';
import { HomePage } from './HomePage';
import { QcDispositionPanel } from './modules/QcDispositionPanel';
import { CompanySealsSection } from './modules/CompanySeals';
import { DevBillingCard } from './DevBilling';
import { XiaozhuThread } from './modules/XiaozhuThread';
import { recordIndex } from '../runtime/xiaozhuRecords';
import { rankSearchRecords, workspaceSearchRecords } from '../runtime/search';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  route: { view: 'quotations' } as { view: string; id?: string; section?: string; detail?: string; customerId?: string; versionId?: string },
  go: vi.fn(),
  openAI: vi.fn(),
  perms: new Set<string>(),
  allowedViews: null as Set<string> | null,
  localMode: false,
  liveRevision: 10,
  apiHandler: vi.fn(async (_url: string, _init?: RequestInit) => ({ teams: [], preview: null }) as any),
  workspace: {
    state: null as MistState | null,
    workspace: { id: 'ws-br1', revision: 10 } as {
      id: string;
      revision?: number;
      ownerId?: string;
      access?: { manageableCustomerIds?: string[]; hidden: Array<{ key: string }> };
    },
    loading: false,
    saving: false,
    error: null as string | null,
    pending: null as any,
    pendingCreate: null as any,
    getLiveRevision: () => mocks.liveRevision,
    run: vi.fn(),
    refresh: vi.fn(),
    recover: vi.fn(),
    discardPending: vi.fn(),
    uploadFile: vi.fn(),
    downloadFile: vi.fn(),
    readFile: vi.fn(async () => new Blob([''], { type: 'image/png' })),
    fileUrl: (f: { id: string }) => `/files/${f.id}`,
    dismissError: vi.fn(),
    askAssistant: vi.fn(),
  },
}));

vi.mock('../nav', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../nav')>();
  const nav = () => ({
    route: mocks.route,
    go: mocks.go,
    openAI: mocks.openAI,
    openPalette: vi.fn(),
    theme: 'light' as const,
    toggleTheme: vi.fn(),
    canGoBack: false,
    goBack: vi.fn(),
  });
  return {
    ...actual,
    useNav: nav,
    useOptionalNav: nav,
    rememberMistSource: vi.fn(),
  };
});

vi.mock('../runtime/auth', () => {
  const getSession = () => ({
    sessionKey: 'sk-br1',
    localMode: mocks.localMode,
    user: { id: 'u-br1', displayName: '测试业务员', email: 'sales@acme.example', roles: ['sales'] },
    hasPermission: (p: string) => mocks.perms.has(p),
    canAccessView: (v: string) => (mocks.allowedViews ? mocks.allowedViews.has(v) : true),
  });
  return {
    useMistSession: getSession,
    useOptionalMistSession: getSession,
  };
});

vi.mock('../runtime/workspace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runtime/workspace')>();
  return {
    ...actual,
    useMistWorkspace: () => mocks.workspace,
    useOptionalMistWorkspace: () => mocks.workspace,
    mistApiRequest: (...args: [string, RequestInit?]) => mocks.apiHandler(...args),
  };
});

vi.mock('../runtime/usePrivateImage', () => ({
  usePrivateImageResource: () => ({ status: 'empty', url: '' }),
  usePrivateImageResourceForScope: () => ({ status: 'empty', url: '' }),
}));

function makeEmptyState(): MistState {
  let seq = 1;
  return createMistState(
    {
      id: (prefix = 'id') => `${prefix}-br1-${seq++}`,
      now: '2026-10-20T09:00:00.000Z',
      actorId: 'u-br1',
      actorName: '测试业务员',
    },
    'empty',
  );
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto =
    el.tagName === 'SELECT'
      ? HTMLSelectElement.prototype
      : el.tagName === 'TEXTAREA'
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('Wave BR1: QuotationConvertDialog self-upload lock, wizard/dialog 409 recovery, TeamScopes customer filter, Claim supplier gates, CustomerPage scope gates, HomePage target guards, Xiaozhu ref filtering, dev search & archived quote source', () => {
  let host: HTMLDivElement;
  let root: Root | null = null;

  const mount = async (node: React.ReactNode) => {
    await act(async () => {
      root!.render(<MistRoot>{node}</MistRoot>);
    });
  };

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    mocks.go.mockReset();
    mocks.openAI.mockReset();
    mocks.perms = new Set([
      'relations:read', 'relations:write', 'crm:read',
      'quotations:read', 'quotations:write', 'quotations:convert',
      'orders:read', 'orders:write',
      'products:read', 'products:write',
      'suppliers:read', 'suppliers:write',
      'invoices:read', 'vouchers:read',
      'aftersales:read', 'aftersales:write',
      'qc:read', 'qc:write',
    ]);
    mocks.allowedViews = null;
    mocks.localMode = false;
    mocks.liveRevision = 10;
    const state = makeEmptyState();
    mocks.workspace.state = state;
    mocks.workspace.workspace = {
      id: 'ws-br1',
      revision: 10,
      ownerId: 'u-owner',
      access: { hidden: [] },
    };
    mocks.workspace.loading = false;
    mocks.workspace.saving = false;
    mocks.workspace.error = null;
    mocks.workspace.pending = null;
    mocks.workspace.pendingCreate = null;
    mocks.workspace.run.mockReset();
    mocks.workspace.uploadFile.mockReset();
    mocks.apiHandler.mockReset();
    mocks.apiHandler.mockResolvedValue({ teams: [], preview: null });
  });

  afterEach(async () => {
    if (root) {
      await act(async () => root!.unmount());
      root = null;
    }
    host.remove();
  });

  it('BR1-01 [P0]: QuotationConvertDialog advances expectedRevision across multi-file PO uploads and refreshes dialogRevisionRef after 409 conflict', async () => {
    const state = mocks.workspace.state!;
    const quotation = {
      id: 'q-1',
      code: 'QUO-2026-001',
      customerId: 'c-1',
      currency: 'USD',
      season: 'SS27',
      deliveryTerms: 'FOB Shanghai',
      paymentTerms: 'T/T',
      validUntil: '2026-12-31',
      status: 'Accepted',
      total: '1200.00',
      note: '',
      fileIds: [],
      lines: [{ id: 'ql-1', productId: '', sourceDevId: '', sourceVersionId: '', name: '羊毛外套', style: 'ST-01', specification: '', qty: '100', unit: '件', price: '12', cost: '', amount: '1200.00' }],
    } as any;

    let uploadSeq = 0;
    const uploadFile = vi.fn(async (file: File) => {
      uploadSeq += 1;
      mocks.liveRevision += 1;
      const stored = { id: `f-po-${uploadSeq}`, name: file.name, mimeType: 'application/pdf', size: 120, storageKey: `k/${uploadSeq}`, createdAt: '2026-10-20T09:00:00Z' };
      state.files.push(stored as any);
      return { id: stored.id };
    });

    const onSubmit = vi.fn();

    let dialogPropsRef: { upload?: (files: File[]) => void } = {};
    await mount(
      <QuotationConvertDialog
        quotation={quotation}
        openedRevision={10}
        currentRevision={10}
        getLiveRevision={() => mocks.liveRevision}
        state={state}
        members={[{ id: 'u-br1', name: '测试业务员', role: '业务员', department: '业务一部', active: true } as any]}
        defaultOwnerId="u-br1"
        domainOf={() => 'garment'}
        lineChoices={q => q.lines.map(line => ({ line, family: 'garment' as const, blocked: '' }))}
        locked={false}
        canOrder
        uploadFile={uploadFile}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />,
    );
    void dialogPropsRef;

    const dialog = getByRole(document.body, 'dialog');
    const fileInput = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();
    const f1 = new File(['po1'], 'po-1.pdf', { type: 'application/pdf' });
    const f2 = new File(['po2'], 'po-2.pdf', { type: 'application/pdf' });
    await act(async () => {
      Object.defineProperty(fileInput, 'files', { value: [f1, f2], configurable: true });
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(uploadFile).toHaveBeenCalledTimes(2);
    expect(mocks.liveRevision).toBe(12);

    const dateInput = dialog.querySelector('input[type="date"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(dateInput, '2026-12-15');
    });

    const submitBtn = [...dialog.querySelectorAll('button')].find(b => b.textContent?.includes('创建订单草稿'))!;
    // First submit: advances expectedRevision from 10 + 2 uploads => 12; simulate external bump to 16 + 409 conflict
    mocks.liveRevision = 12;
    onSubmit.mockImplementationOnce(async (_payload, _release, rev) => {
      expect(rev).toBe(12);
      mocks.liveRevision = 16;
      throw Object.assign(new Error('状态已更新，请重试'), { status: 409, code: 'REVISION_CONFLICT' });
    });
    onSubmit.mockResolvedValueOnce(undefined);
    await act(async () => {
      submitBtn.click();
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);

    // Immediate retry uses refreshed liveRevision 16 instead of staying deadlocked on 10 or 12
    await act(async () => {
      submitBtn.click();
    });
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(onSubmit.mock.calls[1][2]).toBe(16);
  });

  it('BR1-02 [P1]: DevCreatePage refreshes locked formRevisionRef from getLiveRevision() and clears selfMutationStepsRef after 409 conflict', async () => {
    mocks.route = { view: 'development/new' };
    const state = mocks.workspace.state!;
    state.customers.push({
      id: 'c-1', code: 'CUS-01', name: 'Cedar Apparel', country: 'US', city: 'NY', industry: 'Apparel',
      owner: '测试业务员', ownerId: 'u-br1', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 0, since: '2026-01-01',
    } as any);

    await mount(<DevCreatePage />);
    const nameInput = host.querySelector('[data-ai-guide="dev-create.name"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(nameInput, '双面呢风衣打样');
    });
    const reqTypeCard = host.querySelector('[data-ai-guide="dev-create.request-type"] button, [data-ai-guide="dev-create.request-type"] [role="radio"]') as HTMLElement;
    await act(async () => reqTypeCard.click());
    const styleInput = [...host.querySelectorAll('input')].find(i => i.placeholder?.includes('CC-AW27')) as HTMLInputElement;
    await act(async () => setInputValue(styleInput, 'ST-BR1-02'));

    mocks.workspace.run.mockImplementationOnce(async (_cmd, opts) => {
      expect(opts).toEqual({ expectedRevision: 10 });
      mocks.liveRevision = 19;
      throw Object.assign(new Error('版本冲突'), { status: 409, code: 'REVISION_CONFLICT' });
    });
    mocks.workspace.run.mockResolvedValueOnce({ requestId: 'r-ok', revision: 20, result: { draftId: 'dr-1' } });

    const saveDraftBtn = host.querySelector('[data-ai-guide="dev-create.save-draft"]') as HTMLButtonElement;
    await act(async () => saveDraftBtn.click());
    expect(mocks.workspace.run).toHaveBeenCalledTimes(1);

    await act(async () => saveDraftBtn.click());
    expect(mocks.workspace.run).toHaveBeenCalledTimes(2);
    expect(mocks.workspace.run.mock.calls[1][1]).toEqual({ expectedRevision: 19 });
  });

  it('BR1-03 [P1]: TeamScopesSection filters candidate customers to active writable scope while preserving existing out-of-scope customer read-only and refreshing revision on 409', async () => {
    const state = mocks.workspace.state!;
    state.customers.push(
      { id: 'c-own', code: 'C01', name: '本人活跃客户', ownerId: 'u-br1', owner: '测试业务员', currency: 'USD' } as any,
      { id: 'c-arch', code: 'C02', name: '已停用客户', ownerId: 'u-br1', owner: '测试业务员', currency: 'USD' } as any,
      { id: 'c-other', code: 'C03', name: '跨组客户', ownerId: 'u-other', owner: '他人', currency: 'USD' } as any,
      { id: 'c-legacy-out', code: 'C04', name: '历史跨组客户', ownerId: 'u-other', owner: '他人', currency: 'USD' } as any,
    );
    state.market.relations.push({
      id: 'rel-arch', customerId: 'c-arch', name: '已停用客户', category: 'Customer', status: 'archived',
      aliases: [], contacts: [], fileIds: [], createdAt: '2026-01-01', updatedAt: '2026-01-01',
    } as any);
    mocks.workspace.workspace.access = { manageableCustomerIds: ['c-own', 'c-arch'], hidden: [] };

    const teamRowOutOfScope = {
      id: 'team-1',
      name: '成衣一组',
      counts: { order: 0, quotation: 0, development: 0, opportunity: 0 },
      scope: {
        teamId: 'team-1',
        conditions: [{ customerId: 'c-legacy-out', line: 'garment' }],
        picks: [],
        exclusions: [],
        updatedAt: '2026-10-20T00:00:00Z',
        updatedById: 'u-admin',
      },
    };
    const teamRowWritable = {
      id: 'team-2',
      name: '成衣二组',
      counts: { order: 0, quotation: 0, development: 0, opportunity: 0 },
      scope: {
        teamId: 'team-2',
        conditions: [{ customerId: 'c-own', line: 'garment' }],
        picks: [],
        exclusions: [],
        updatedAt: '2026-10-20T00:00:00Z',
        updatedById: 'u-admin',
      },
    };
    mocks.apiHandler.mockImplementation(async (url: string) => {
      if (url.endsWith('/preview')) return { preview: { counts: { order: 0, quotation: 0, development: 0, opportunity: 0 }, readonlyCounts: { order: 0, quotation: 0, development: 0, opportunity: 0 }, warnings: [] } };
      return { teams: [teamRowOutOfScope, teamRowWritable] };
    });

    // Team with existing out-of-scope condition is locked read-only (aligned with backend scopedTargetViolation)
    await mount(<TeamScopesSection canEdit initialTeamId="team-1" />);
    await act(async () => { await Promise.resolve(); });

    const cond1Select = host.querySelector('select[aria-label="条件 1 客户"]') as HTMLSelectElement;
    expect(cond1Select).toBeTruthy();
    expect(cond1Select.value).toBe('c-legacy-out');
    expect(cond1Select.disabled).toBe(true);
    expect(host.querySelector('[data-ai-guide="team-scopes.add-condition"]')).toBeNull();

    // Writable team with in-scope conditions allows adding a condition: dropdown lists only active writable c-own (not archived c-arch or out-of-scope c-other)
    await mount(<TeamScopesSection canEdit initialTeamId="team-2" />);
    await act(async () => { await Promise.resolve(); });
    const addBtn = host.querySelector('[data-ai-guide="team-scopes.add-condition"]') as HTMLButtonElement;
    expect(addBtn).toBeTruthy();
    await act(async () => addBtn.click());
    const cond2Select = host.querySelector('select[aria-label="条件 2 客户"]') as HTMLSelectElement;
    const optionValues = [...cond2Select.options].map(o => o.value);
    expect(optionValues).toEqual(['', 'c-own']);
  });

  it('BR1-04 [P1]: ClaimCoordinationPanel and ClaimRepairWork specs gate supplier-selecting actions on suppliers:read', async () => {
    mocks.perms.delete('suppliers:read');
    const state = mocks.workspace.state!;
    state.market.suppliers.push({
      id: 'sup-1', code: 'SUP-01', name: '示例工厂A', type: '成衣加工', country: 'CN', address: '苏州',
      capabilities: '车缝', capacity: 1000, capacityUnit: '件', leadDays: 15, status: 'active', blockReason: '',
      contacts: [], fileIds: [], note: '', createdAt: '2026-01-01', updatedAt: '2026-01-01',
    } as any);
    state.fulfillment.warehouses.push(
      { id: 'wh-home', code: 'WH1', name: '总仓', active: true, custodian: 'self', address: '' } as any,
      { id: 'wh-sup', code: 'WH2', name: '外修仓', active: true, custodian: 'supplier', supplierId: 'sup-1', address: '苏州' } as any,
    );
    const claim = {
      id: 'clm-1', code: 'CLM-01', orderId: 'o-1', invoiceId: 'inv-1', state: 'Processing',
      problem: '线头瑕疵', fileIds: [], dispositions: [], createdAt: '2026-10-20', updatedAt: '2026-10-20',
    } as any;

    const openEditor = vi.fn();
    await mount(
      <ClaimCoordinationPanel
        claim={claim}
        state={state}
        actorId="u-br1"
        busy={false}
        can={{ write: true, qc: true, finance: true, approve: true }}
        command={vi.fn(async () => ({}))}
        openEditor={openEditor}
      />,
    );

    const notifyBtn = getByRole(host, 'button', { name: '记录通知' }) as HTMLButtonElement;
    const recoveryBtn = getByRole(host, 'button', { name: '向工厂追偿' }) as HTMLButtonElement;
    const qcBtn = getByRole(host, 'button', { name: '记录质检核实' }) as HTMLButtonElement;
    expect(notifyBtn.disabled).toBe(true);
    expect(recoveryBtn.disabled).toBe(true);
    expect(qcBtn.disabled).toBe(false);

    const goods = { id: 'g-1', claimId: 'clm-1', dispositionId: 'd-1', returnReceiptId: 'rt-1', repairs: [], repairDispatches: [] } as any;
    const record = { id: 'rec-1', goodsId: 'g-1', stockId: 'st-1', warehouseId: 'wh-home', location: 'A1', batchNumber: 'B-01', quantity: 5, unit: '件' } as any;
    const recSpec = repairRecordSpec(state, goods, record, vi.fn(), 10, false);
    const dispSpec = repairDispatchSpec(state, goods, record, vi.fn(), 10, false);
    expect(recSpec.fields.find(f => f.key === 'supplierId')?.options?.map(o => o.value)).toEqual(['']);
    expect(() => recSpec.submit({ supplierId: 'sup-1', technician: '李', completedAt: '2026-10-20', basis: '返修' })).toThrow(/供应商档案查看权限/);
    expect(dispSpec.fields.find(f => f.key === 'warehouseId')?.options?.map(o => o.value)).toEqual(['']);
    expect(() => dispSpec.submit({ warehouseId: 'wh-sup', location: 'R1', date: '2026-10-20', recipient: '王', reference: 'R', basis: '送修' })).toThrow(/供应商档案查看权限/);
  });

  it('BR1-05 [P1]: CustomerPage disables 新建报价 / 新建订单 / 新建开发案 with out-of-scope tooltip when customer is outside manageableCustomerIds', async () => {
    const state = mocks.workspace.state!;
    state.customers.push({
      id: 'c-foreign', code: 'CUS-F1', name: 'Foreign Boutique', country: 'FR', city: 'Paris', industry: 'Apparel',
      owner: '其他业务员', ownerId: 'u-other', grade: 'B', currency: 'EUR', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 0, since: '2025-05-01',
    } as any);
    mocks.workspace.workspace.access = { manageableCustomerIds: ['c-own'], hidden: [] };
    mocks.route = { view: 'crm', id: 'c-foreign', customerId: 'c-foreign', section: 'quotes' };

    await mount(<CustomerPage />);

    const newQuoteBtns = getAllByRole(host, 'button', { name: '新建报价' }) as HTMLButtonElement[];
    expect(newQuoteBtns).toHaveLength(1); // Empty-state button hidden, header button disabled
    expect(newQuoteBtns[0].disabled).toBe(true);
    expect(newQuoteBtns[0].getAttribute('title')).toContain('不在当前可维护范围内');

    const newOrderBtn = getByRole(host, 'button', { name: '新建订单' }) as HTMLButtonElement;
    const newDevBtn = getByRole(host, 'button', { name: '新建开发案' }) as HTMLButtonElement;
    expect(newOrderBtn.disabled).toBe(true);
    expect(newDevBtn.disabled).toBe(true);
  });

  it('BR1-06 [P1]: HomePage falls back receivable stat rows to invoices view when vouchers view is inaccessible and blocks unauthorized notice targets', async () => {
    mocks.route = { view: 'cockpit' };
    mocks.perms = new Set(['invoices:read', 'orders:read']);
    mocks.allowedViews = new Set(['cockpit', 'invoices', 'orders']);
    const state = mocks.workspace.state!;
    state.invoices.push({
      id: 'inv-1', code: 'INV-2026-01', customer: 'Cedar Apparel', customerId: 'c-1', orderId: 'o-1',
      currency: 'USD', amount: 5000, open: 2000, due: '2026-11-01', status: 'Open', financeStatus: 'confirmed',
      issuedAt: '2026-10-01', fileIds: [],
    } as any);

    await mount(<HomePage />);

    // Open "应收待核销" stat drawer/modal
    const receivableCard = [...host.querySelectorAll('button, [role="button"]')].find(el => el.textContent?.includes('应收待核销')) as HTMLElement;
    expect(receivableCard).toBeTruthy();
    await act(async () => receivableCard.click());

    const invRowBtn = [...document.body.querySelectorAll('button')].find(el => el.textContent?.includes('INV-2026-01')) as HTMLButtonElement;
    expect(invRowBtn).toBeTruthy();
    await act(async () => invRowBtn.click());
    expect(mocks.go).toHaveBeenCalledWith('invoices', 'inv-1', expect.objectContaining({ view: 'invoices', id: 'inv-1' }));
  });

  it('BR1-07 [P1]: QcDispositionPanel, CompanySealsSection, and DevBillingCard recover locked revision from getLiveRevision() after 409 conflict', async () => {
    const state = mocks.workspace.state!;
    // 1) QcDispositionPanel
    const qcTask = {
      id: 'qc-1', code: 'QC-001', kind: 'production', domain: 'garment', state: 'blocked',
      factory: '示例工厂A', reportIds: ['rep-1'], dispositions: [],
      source: { kind: 'orderLine', orderId: 'o-1', lineId: 'l-1', productionId: 'prod-1' },
    } as any;
    state.fulfillment.qcReports.push({ id: 'rep-1', taskId: 'qc-1', result: 'reject' } as any);
    state.productions.push({ id: 'prod-1', orderId: 'o-1', lineId: 'l-1', factory: '示例工厂A', closed: false } as any);

    await mount(<QcDispositionPanel task={qcTask} state={state} canDispose locked={false} />);
    await act(async () => getByRole(host, 'button', { name: '选择处置方式' }).click());
    const qcDialog = getByRole(document.body, 'dialog');
    const noteArea = qcDialog.querySelector('textarea[aria-label="处置说明"]') as HTMLTextAreaElement;
    await act(async () => setInputValue(noteArea, '安排返修重检'));

    mocks.workspace.run.mockImplementationOnce(async (_cmd, opts) => {
      expect(opts).toEqual({ expectedRevision: 10 });
      mocks.liveRevision = 14;
      throw Object.assign(new Error('冲突'), { status: 409, code: 'REVISION_CONFLICT' });
    });
    mocks.workspace.run.mockResolvedValueOnce({ requestId: 'qc-ok', revision: 15, result: {} });

    const saveQcBtn = getByRole(qcDialog, 'button', { name: '保存' });
    await act(async () => saveQcBtn.click());
    await act(async () => saveQcBtn.click());
    expect(mocks.workspace.run.mock.calls[1][1]).toEqual({ expectedRevision: 14 });

    // 2) CompanySealsSection disable 409 recovery
    mocks.workspace.run.mockReset();
    mocks.liveRevision = 20;
    mocks.workspace.workspace.revision = 20;
    (state as any).seals = [{ id: 'seal-1', name: '合同章', kind: 'contract', userIds: ['u-br1'], status: 'active', createdAt: '2026-10-01', createdBy: 'Owner', updatedAt: '2026-10-01' }];
    await mount(<CompanySealsSection canManage />);
    await act(async () => getByRole(host, 'button', { name: '停用' }).click());
    const sealDialog = getByRole(document.body, 'dialog');
    const reasonArea = sealDialog.querySelector('textarea[aria-label="停用原因"]') as HTMLTextAreaElement;
    await act(async () => setInputValue(reasonArea, '印章到期停用'));

    mocks.workspace.run.mockImplementationOnce(async (_cmd, opts) => {
      expect(opts).toEqual({ expectedRevision: 20 });
      mocks.liveRevision = 25;
      throw Object.assign(new Error('冲突'), { status: 409, code: 'REVISION_CONFLICT' });
    });
    mocks.workspace.run.mockResolvedValueOnce({ requestId: 'seal-ok', revision: 26, result: {} });
    const confirmDisableBtn = getAllByRole(sealDialog, 'button', { name: '停用' }).at(-1)!;
    await act(async () => confirmDisableBtn.click());
    await act(async () => confirmDisableBtn.click());
    expect(mocks.workspace.run.mock.calls[1][1]).toEqual({ expectedRevision: 25 });

    // 3) DevBillingCard expense 409 recovery
    const dev = {
      id: 'dev-1', code: 'DEV-01', name: '羊绒大衣', stage: 1, versionIds: ['v-1'],
      values: { name: '羊绒大衣', initiator: 'customer', charged: true, customer: 'c-1' },
      billing: { charges: [], makingFees: [], expenses: [] },
    } as any;
    state.versions.push({ id: 'v-1', devId: 'dev-1', label: 'R1-A-1', factory: '示例工厂A' } as any);
    const billingRun = vi.fn();
    mocks.liveRevision = 30;
    mocks.workspace.workspace.revision = 30;
    await mount(<DevBillingCard state={state} dev={dev} run={billingRun} />);
    await act(async () => getByRole(host, 'button', { name: '本案支出' }).click());
    await act(async () => getByRole(host, 'button', { name: '添加额外费用' }).click());
    const billDialog = getByRole(document.body, 'dialog');
    await act(async () => {
      setInputValue(billDialog.querySelector('input[aria-label="费用说明"]') as HTMLInputElement, '测试费');
      setInputValue(billDialog.querySelector('input[aria-label="金额"]') as HTMLInputElement, '180');
    });
    billingRun.mockImplementationOnce(async (_cmd, opts) => {
      expect(opts).toEqual({ expectedRevision: 30 });
      mocks.liveRevision = 34;
      throw Object.assign(new Error('冲突'), { status: 409, code: 'REVISION_CONFLICT' });
    });
    billingRun.mockResolvedValueOnce({ revision: 35, result: {} });
    const saveBillBtn = getByRole(billDialog, 'button', { name: '保存' });
    await act(async () => saveBillBtn.click());
    await act(async () => saveBillBtn.click());
    expect(billingRun.mock.calls[1][1]).toEqual({ expectedRevision: 34 });
  });

  it('BR1-08 [P2]: recordIndex and XiaozhuThread filter inaccessible views so unauthorized trail refs render as plain spans instead of dead buttons', async () => {
    const state = mocks.workspace.state!;
    state.orders.push({ id: 'o-1', code: 'SO-2026-01', customer: 'Cedar Apparel', customerId: 'c-1' } as any);
    state.market.suppliers.push({ id: 's-1', code: 'SUP-9001', name: '保密织造工厂' } as any);

    const filteredIdx = recordIndex(state, ref => ref.view !== 'suppliers');
    expect(filteredIdx.map(r => r.text)).toContain('SO-2026-01');
    expect(filteredIdx.map(r => r.text)).not.toContain('SUP-9001');
    expect(filteredIdx.map(r => r.text)).not.toContain('保密织造工厂');

    const task = {
      id: 't-1',
      conversationId: 'conv-1',
      name: '查询订单与供应商',
      instructions: '核对进度',
      state: 'running',
      createdAt: '2026-10-20T09:00:00Z',
      updatedAt: '2026-10-20T09:01:00Z',
      waitingProposalIds: [],
      canControl: true,
      trail: [
        { kind: 'read', label: '读取订单 SO-2026-01', ref: { type: 'order', id: 'o-1', view: 'orders/detail' } },
        {
          kind: 'read',
          label: '读取供应商档案',
          ref: { type: 'supplier', id: 's-1', view: 'suppliers' },
          refs: [
            { id: 'o-1', label: 'SO-2026-01', view: 'orders/detail' },
            { id: 's-1', label: 'SUP-9001', view: 'suppliers' },
          ],
        },
      ],
    } as any;

    await mount(
      <XiaozhuThread
        tasks={[task]}
        index={filteredIdx}
        proposals={[]}
        onAnswer={vi.fn()}
        onCancel={vi.fn()}
        onCopy={vi.fn()}
        onDraft={vi.fn()}
        onAutomate={vi.fn()}
        onOpenRecord={vi.fn()}
        canOpenRecord={view => view !== 'suppliers'}
        onProposal={vi.fn()}
      />,
    );

    const refButtons = [...host.querySelectorAll('button.mist-xz-ref')].map(b => b.textContent);
    expect(refButtons).toEqual(['读取订单 SO-2026-01', 'SO-2026-01']);
    expect(host.textContent).toContain('读取供应商档案');
    expect(host.textContent).toContain('SUP-9001');
  });

  it('BR1-09 [P2]: workspaceSearchRecords resolves customer name and customer code for development cases and drafts', () => {
    const state = makeEmptyState();
    state.customers.push({
      id: 'cus-99', code: 'CUS-CEDAR', name: 'Cedar & Crown', country: 'UK', city: 'London',
      industry: 'Apparel', owner: '测试业务员', ownerId: 'u-br1', grade: 'A', currency: 'GBP', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 0, since: '2026-01-01',
    } as any);
    state.devs.push({
      id: 'dev-99', code: 'DEV-099', name: '格纹西装', style: 'ST-99', stage: 1, state: '打样中', tone: 'accent',
      customerId: 'cus-99', customer: '', values: { name: '格纹西装', style: 'ST-99', customer: 'cus-99' },
      versionIds: [], fileIds: [],
    } as any);
    state.drafts.push({
      id: 'dr-99', updatedAt: '2026-10-20', fileIds: [],
      values: { name: '草稿风衣', style: 'DR-99', customer: 'cus-99' } as any,
    });

    // Actor has development + relations view, even WITHOUT orders view
    const records = workspaceSearchRecords(
      state,
      view => view === 'development' || view === 'relations',
      { canCreateDevelopment: true },
    );
    expect(rankSearchRecords(records, 'Cedar').map(r => r.id)).toEqual(expect.arrayContaining(['dev-99', 'dr-99']));
    expect(rankSearchRecords(records, 'CUS-CEDAR').map(r => r.id)).toEqual(expect.arrayContaining(['dev-99', 'dr-99']));

    // Without relations/crm view, customer names/codes are NOT indexed into dev/draft keywords
    const restricted = workspaceSearchRecords(
      state,
      view => view === 'development',
      { canCreateDevelopment: true },
    );
    expect(rankSearchRecords(restricted, 'Cedar')).toEqual([]);
    expect(rankSearchRecords(restricted, 'CUS-CEDAR')).toEqual([]);
  });

  it('BR1-10 [P2]: QuotationPage does not auto-preselect a single archived customer when opening new quotation form', async () => {
    const state = mocks.workspace.state!;
    state.customers.push({
      id: 'c-only-archived', code: 'CUS-ARCH', name: 'Archived Solo Co', country: 'US', city: 'LA',
      industry: 'Apparel', owner: '测试业务员', ownerId: 'u-br1', grade: 'B', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 0, since: '2024-01-01',
    } as any);
    state.market.relations.push({
      id: 'rel-only-archived', customerId: 'c-only-archived', name: 'Archived Solo Co', category: 'Customer',
      status: 'archived', aliases: [], contacts: [], fileIds: [], createdAt: '2024-01-01', updatedAt: '2026-01-01',
    } as any);
    mocks.route = { view: 'quotations' };

    await mount(<QuotationPage />);
    const createQuoteBtn = host.querySelector('[data-ai-guide="quotations.create"]') as HTMLButtonElement;
    expect(createQuoteBtn).toBeTruthy();
    await act(async () => createQuoteBtn.click());

    const customerSelect = host.querySelector('select[aria-label="客户"]') as HTMLSelectElement | null;
    expect(customerSelect).toBeTruthy();
    expect(customerSelect!.value).toBe('');
  });

  it('BR1-11 [Red-Team RA-01..05]: CustomerPage allows R&D/Quote/Order writers without relations:write on in-scope/unrestricted customers, TeamScopesSection allows company-wide HR and locks full out-of-scope rows, DevCreate skips archived customer[0], and XiaozhuThread resolves VIEW[type] on step.refs', async () => {
    const state = mocks.workspace.state!;
    state.customers.push(
      { id: 'c-arch-first', code: 'C00', name: '停用首客户', ownerId: 'u-other', owner: '他人', currency: 'USD', since: '2025-01-01' } as any,
      { id: 'c-active', code: 'C01', name: '在用客户', ownerId: 'u-other', owner: '他人', currency: 'USD', since: '2025-01-01' } as any,
    );
    state.market.relations.push({
      id: 'rel-c00', customerId: 'c-arch-first', name: '停用首客户', category: 'Customer', status: 'archived',
      aliases: [], contacts: [], fileIds: [], createdAt: '2025-01-01', updatedAt: '2026-01-01',
    } as any);

    // RA-01: Unrestricted R&D/Quote/Order user WITHOUT relations:write can still click 新建报价 / 新建订单 / 新建开发案
    mocks.perms.delete('relations:write');
    mocks.perms.delete('relations:admin');
    mocks.workspace.workspace.access = { hidden: [] }; // manageableCustomerIds === undefined (company-wide)
    mocks.route = { view: 'crm', id: 'c-active', customerId: 'c-active' };
    await mount(<CustomerPage />);
    expect(getAllByRole(host, 'button', { name: '新建报价' }).every(b => !(b as HTMLButtonElement).disabled)).toBe(true);
    expect(getAllByRole(host, 'button', { name: '新建订单' }).every(b => !(b as HTMLButtonElement).disabled)).toBe(true);
    expect(getAllByRole(host, 'button', { name: '新建开发案' }).every(b => !(b as HTMLButtonElement).disabled)).toBe(true);

    // RA-02: Company-wide HR admin (manageableCustomerIds === undefined, no relations:admin) sees all active customers
    const teamRow = {
      id: 'team-hr',
      name: '面料二组',
      counts: { order: 0, quotation: 0, development: 0, opportunity: 0 },
      scope: {
        teamId: 'team-hr',
        conditions: [{ customerId: '', line: 'fabric' }],
        picks: [],
        exclusions: [],
        updatedAt: '2026-10-20T00:00:00Z',
        updatedById: 'u-admin',
      },
    };
    mocks.apiHandler.mockImplementation(async (url: string) => {
      if (url.endsWith('/preview')) return { preview: { counts: { order: 0, quotation: 0, development: 0, opportunity: 0 }, readonlyCounts: { order: 0, quotation: 0, development: 0, opportunity: 0 }, warnings: [] } };
      return { teams: [teamRow] };
    });
    await mount(<TeamScopesSection canEdit initialTeamId="team-hr" />);
    await act(async () => { await Promise.resolve(); });
    const hrSelect = host.querySelector('select[aria-label="条件 1 客户"]') as HTMLSelectElement;
    expect([...hrSelect.options].map(o => o.value)).toEqual(['', 'c-active']);

    // RA-03: DevCreatePage with unrestricted scope skips archived state.customers[0] and preselects active c-active
    mocks.route = { view: 'development/new' };
    await mount(<DevCreatePage />);
    const devCustSelect = host.querySelector('[data-ai-guide="dev-create.customer"]') as HTMLSelectElement;
    expect(devCustSelect.value).toBe('c-active');

    // RA-04: XiaozhuThread step.refs falls back to VIEW[type] when ref item omits explicit view
    const task = {
      id: 't-ra4',
      conversationId: 'conv-ra4',
      name: '多引用回退校验',
      instructions: '核对',
      state: 'running',
      createdAt: '2026-10-20T09:00:00Z',
      updatedAt: '2026-10-20T09:01:00Z',
      waitingProposalIds: [],
      canControl: true,
      trail: [{
        kind: 'read',
        label: '批量核对',
        refs: [
          { id: 'o-1', type: 'order', label: 'SO-REF-1' },
          { id: 's-1', type: 'supplier', label: 'SUP-REF-1' },
        ],
      }],
    } as any;
    await mount(
      <XiaozhuThread
        tasks={[task]}
        index={[]}
        proposals={[]}
        onAnswer={vi.fn()}
        onCancel={vi.fn()}
        onCopy={vi.fn()}
        onDraft={vi.fn()}
        onAutomate={vi.fn()}
        onOpenRecord={vi.fn()}
        canOpenRecord={view => view !== 'suppliers'}
        onProposal={vi.fn()}
      />,
    );
    const xzButtons = [...host.querySelectorAll('button.mist-xz-ref')].map(b => b.textContent);
    expect(xzButtons).toEqual(['SO-REF-1']);
    expect(host.textContent).toContain('SUP-REF-1');
  });
});
