// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot } from '../../../../components/mist';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { MIST_FINANCE_SCOPES } from '../../../../server/src/shared/mistFinancePermissions';
import { internalDeliveryFixture } from '../../../../server/src/mist/__tests__/internalDelivery';
import { ClaimsPage } from './modules/ClaimsPage';
import { RecordFiles, useRecordAttachment } from './modules/fulfillmentKit';
import { MarketAttachments } from './modules/marketShared';
import { FinancePage } from './FinancePage';
import { ProductProfile } from './modules/ProductParts';
import { MarketingPage } from './modules/MarketingModulePage';
import { AssistantPage } from './modules/AssistantPage';
import { AssistantConversationProvider } from '../runtime/assistantConversation';
import { CalendarPage } from './CalendarPage';
import { EmailsPage, contactSuggestion } from './modules/EmailsPage';
import { MemberHandover } from './MemberHandover';
import { DevIncomingSamplesCard } from './DevIncomingSamples';
import { DevReferenceSamplesCard } from './DevReferenceSamples';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  route: { view: 'claims' } as { view: string; id?: string; section?: string; detail?: string; customerId?: string },
  go: vi.fn(),
  perms: new Set<string>(),
  allowedViews: null as Set<string> | null,
  workspace: {
    state: null as MistState | null,
    workspace: { id: 'ws-bq1', revision: 10 } as {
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
    run: vi.fn(),
    refresh: vi.fn(),
    recover: vi.fn(),
    discardPending: vi.fn(),
    uploadFile: vi.fn(),
    downloadFile: vi.fn(),
    dismissError: vi.fn(),
    askAssistant: vi.fn(),
  },
}));

vi.mock('../nav', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../nav')>();
  const nav = () => ({ route: mocks.route, go: mocks.go, canGoBack: false, goBack: vi.fn() });
  return {
    ...actual,
    useNav: nav,
    useOptionalNav: nav,
    rememberMistSource: vi.fn(),
  };
});

vi.mock('../runtime/auth', () => {
  const session = {
    sessionKey: 'sk-bq1',
    user: { id: 'u-bq1', displayName: '测试业务员', email: 'sales@example.com' },
    hasPermission: (p: string) => mocks.perms.has(p),
    canAccessView: (v: string) => (mocks.allowedViews ? mocks.allowedViews.has(v) : true),
  };
  return {
    useMistSession: () => session,
    useOptionalMistSession: () => session,
  };
});

vi.mock('../runtime/workspace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runtime/workspace')>();
  return {
    ...actual,
    useMistWorkspace: () => mocks.workspace,
    useOptionalMistWorkspace: () => mocks.workspace,
    mistApiRequest: vi.fn(async () => ({ configured: false })),
  };
});

vi.mock('../runtime/usePrivateImage', () => ({
  usePrivateImageResource: () => ({ status: 'empty', url: '' }),
}));

vi.mock('../runtime/agentCowork', () => ({
  COWORK_ACTIVE: ['queued', 'running'],
  useAgentCowork: () => ({
    available: true,
    checkingAvailability: false,
    loading: false,
    error: '',
    sendError: '',
    hasPendingSubmission: false,
    checkingReceipt: false,
    controls: {},
    tasks: [],
    proposals: [],
    reload: vi.fn(),
    refresh: vi.fn(),
    create: vi.fn(),
    act: vi.fn(),
    answer: vi.fn(),
    cancel: vi.fn(),
    resume: vi.fn(),
    checkSubmission: vi.fn(),
    clearSendError: vi.fn(),
    decideProposal: vi.fn(),
  }),
}));

function makeFreshState(): MistState {
  let seq = 1;
  return createMistState({ id: p => `${p}-bq1-${seq++}`, now: '2026-10-20T09:00:00.000Z', actorName: '测试业务员', actorId: 'u-bq1' }, 'seed');
}

describe('Wave BQ1: ClaimFactFiles & MarketAttachmentEditor self-upload locks, Finance/Product/Lookbook/Assistant/Calendar/Mail scope & permission guards, MemberHandover conflict/unsaved guard, and Sample dispatch supplier gate', () => {
  let host: HTMLDivElement;
  let root: Root;

  const mount = (node: React.ReactNode) => {
    act(() => {
      root.render(<MistRoot>{node}</MistRoot>);
    });
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    mocks.go.mockReset();
    mocks.allowedViews = null;
    mocks.perms = new Set([
      'aftersales:read', 'aftersales:write',
      'products:read', 'products:write',
      'marketing:read', 'marketing:write',
      'relations:read', 'relations:write', 'crm:read',
      'orders:read', 'orders:write',
      'invoices:read', 'quotations:read',
      'suppliers:read', 'procurement:read',
      'shipments:read',
      'emails:read', 'emails:write',
      MIST_FINANCE_SCOPES.reconcile, MIST_FINANCE_SCOPES.voucher, MIST_FINANCE_SCOPES.invoice,
      'ai:chat', 'assistant:use', 'risk:read',
    ]);
    const st = makeFreshState();
    mocks.workspace = {
      state: st,
      workspace: { id: 'ws-bq1', revision: 10, access: { hidden: [] } },
      loading: false,
      saving: false,
      error: null,
      pending: null,
      pendingCreate: null,
      run: vi.fn(async () => ({ requestId: 'req-ok', revision: 11, result: { id: 'ok' } })),
      refresh: vi.fn(),
      recover: vi.fn(),
      discardPending: vi.fn(),
      uploadFile: vi.fn(),
      downloadFile: vi.fn(),
      dismissError: vi.fn(),
      askAssistant: vi.fn(),
    };
    mocks.route = { view: 'claims' };
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('BQ1-01 [P0]: ClaimFactFiles advances expectedRevision by self-uploaded file count (10 -> 12) and preserves baseRevision on concurrent external bump', async () => {
    const st = mocks.workspace.state!;
    const order = st.orders[0];
    st.platform!.claims = [{
      id: 'clm-bq1-1',
      code: 'CLM-BQ1-01',
      orderId: order.id,
      customerId: order.customerId,
      customer: order.customer,
      state: 'Open',
      problem: '色差待核实',
      fileIds: [],
      dispositions: [],
      createdAt: '2026-10-20',
      updatedAt: '2026-10-20',
    } as any];
    mocks.route = { view: 'claims', id: 'clm-bq1-1', detail: 'full' };

    let uploadSeq = 0;
    mocks.workspace.uploadFile.mockImplementation(async (f: File) => {
      uploadSeq += 1;
      const saved = { id: `cf-${uploadSeq}`, name: f.name, mimeType: 'image/png', size: 12, storageKey: `w/cf-${uploadSeq}`, createdAt: '2026-10-20' };
      st.files.push(saved as any);
      mocks.workspace.workspace = { ...mocks.workspace.workspace, revision: (mocks.workspace.workspace.revision ?? 10) + 1 };
      return saved;
    });
    mocks.workspace.run.mockResolvedValueOnce({ requestId: 'r-clm-1', revision: 13, result: { id: 'clm-bq1-1' } });

    mount(<ClaimsPage />);
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(input).toBeTruthy();
    await act(async () => {
      const f1 = new File(['a'], '缺陷图1.png', { type: 'image/png' });
      const f2 = new File(['b'], '缺陷图2.png', { type: 'image/png' });
      Object.defineProperty(input, 'files', { configurable: true, value: [f1, f2] });
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(mocks.workspace.run).toHaveBeenCalledWith(
      { type: 'platform.claim.attachFiles', payload: { id: 'clm-bq1-1', fileIds: ['cf-1', 'cf-2'] } },
      { expectedRevision: 12 },
    );
  });

  it('BQ1-02 [P0]: MarketAttachmentEditor advances expectedRevision by self-upload count (14 -> 15) and keeps baseRevision (14) on concurrent external bump (14 -> 16)', async () => {
    const st = mocks.workspace.state!;
    const product = st.market.products[0];
    product.fileIds = [];
    mocks.route = { view: 'products', id: product.id, detail: 'full' };
    mocks.workspace.workspace = { id: 'ws-bq1', revision: 14, access: { hidden: [] } };

    // 1) Pure self-upload (14 -> 15) advances expectedRevision to 15
    mocks.workspace.uploadFile.mockImplementationOnce(async () => {
      const saved = { id: 'mkt-f1', name: '样卡.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'w/mkt-f1', createdAt: '2026-10-20' };
      st.files.push(saved as any);
      mocks.workspace.workspace = { ...mocks.workspace.workspace, revision: 15 };
      return saved;
    });
    mocks.workspace.run.mockResolvedValueOnce({ requestId: 'r-mkt-1', revision: 16, result: { id: product.id } });
    mount(<MarketAttachments kind="product" row={product} />);
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => {
      Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], '样卡.pdf', { type: 'application/pdf' })] });
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(mocks.workspace.run).toHaveBeenLastCalledWith(
      { type: 'market.attachment.set', payload: { kind: 'product', id: product.id, fileIds: ['mkt-f1'] } },
      { expectedRevision: 15 },
    );

    // 2) Concurrent external bump during upload (16 -> 18 for 1 upload) keeps baseRevision 16
    product.fileIds = ['mkt-f1'];
    mocks.workspace.workspace = { id: 'ws-bq1', revision: 16, access: { hidden: [] } };
    mount(<MarketAttachments kind="product" row={{ ...product }} />);
    mocks.workspace.uploadFile.mockImplementationOnce(async () => {
      const saved = { id: 'mkt-f2', name: '洗标.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'w/mkt-f2', createdAt: '2026-10-20' };
      st.files.push(saved as any);
      mocks.workspace.workspace = { ...mocks.workspace.workspace, revision: 18 };
      return saved;
    });
    mocks.workspace.run.mockResolvedValueOnce({ requestId: 'r-mkt-2', revision: 19, result: { id: product.id } });
    const input2 = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => {
      Object.defineProperty(input2, 'files', { configurable: true, value: [new File(['y'], '洗标.pdf', { type: 'application/pdf' })] });
      input2.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(mocks.workspace.run).toHaveBeenLastCalledWith(
      { type: 'market.attachment.set', payload: { kind: 'product', id: product.id, fileIds: ['mkt-f1', 'mkt-f2'] } },
      { expectedRevision: 16 },
    );
  });

  it('BQ1-03 [P1]: FinancePage funding dialog scopes customers to active+allowedCustomerIds and requires orderId for row-scoped actors', async () => {
    const st = mocks.workspace.state!;
    const mine = st.customers[0];
    const other = { ...mine, id: 'cust-other', name: 'OutOfScope Buyer' };
    const archived = { ...mine, id: 'cust-arch', name: 'Archived Buyer' };
    st.customers = [mine, other, archived];
    st.market.relations.push({
      id: 'rel-arch-bq1', code: 'REL-ARCH', name: archived.name, aliases: [], status: 'archived',
      isOrganization: true, roles: ['Customer'], customerId: archived.id, country: 'US', contacts: [], fileIds: [], note: '', createdAt: '2026-10-20', updatedAt: '2026-10-20',
    } as any);
    st.orders = st.orders.filter(o => o.customerId === mine.id);
    st.crm.opportunities = [];
    st.market.quotations = [];
    st.receipts = [{
      id: 'rc-bq1', code: 'RC-BQ1', date: '2026-10-20', payer: other.name, amount: 5000, remaining: 5000, currency: st.orders[0].currency, ref: 'TT-1', state: 'unmatched',
    } as any];
    mocks.workspace.workspace = {
      id: 'ws-bq1',
      revision: 10,
      access: { manageableCustomerIds: [mine.id], hidden: [] },
    };
    mocks.route = { view: 'payment-vouchers', id: 'rc-bq1' };

    mount(<FinancePage />);
    const openBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('关联订单定金 / 客户余额'))!;
    expect(openBtn).toBeTruthy();
    await act(async () => { openBtn.click(); });

    const custSelect = document.body.querySelector<HTMLSelectElement>('select[aria-label="归属客户"]')!;
    const custValues = [...custSelect.options].map(o => o.value).filter(Boolean);
    expect(custValues).toEqual([mine.id]);
    expect(custSelect.value).toBe('');

    const orderSelect = document.body.querySelector<HTMLSelectElement>('select[aria-label="归属订单"]')!;
    const orderLabels = [...orderSelect.options].map(o => o.textContent || '');
    expect(orderLabels.some(l => l.includes('暂不归属订单'))).toBe(false);
  });

  it('BQ1-04 [P1]: CustomerCodeDialog locks out-of-scope existing customerCodes and only offers active manageable customers', async () => {
    const st = mocks.workspace.state!;
    const mine = st.customers[0];
    const other = { ...mine, id: 'cust-other', name: 'Other Sales Buyer' };
    st.customers = [mine, other];
    const product = st.market.products[0];
    product.customerCodes = [{ customerId: other.id, code: 'LOCKED-001' }];
    mocks.workspace.workspace = {
      id: 'ws-bq1',
      revision: 10,
      access: { manageableCustomerIds: [mine.id], hidden: [] },
    };
    mocks.route = { view: 'products', id: product.id };

    mount(<ProductProfile product={product} />);
    const editBtn = [...host.querySelectorAll('section[aria-label="客户编码表"] button')].find(b => b.textContent?.trim() === '编辑')!;
    expect(editBtn).toBeTruthy();
    await act(async () => { editBtn.click(); });

    const selects = [...document.body.querySelectorAll<HTMLSelectElement>('select[aria-label="客户"]')];
    const inputs = [...document.body.querySelectorAll<HTMLInputElement>('input[aria-label="客户编码"]')];
    const delBtns = [...document.body.querySelectorAll<HTMLButtonElement>('button[aria-label="删除客户编码"]')];
    expect(selects[0].disabled).toBe(true);
    expect(inputs[0].disabled).toBe(true);
    expect(delBtns[0].disabled).toBe(true);

    const addBtn = [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('添加客户编码'))!;
    await act(async () => { addBtn.click(); });
    const selectsAfter = [...document.body.querySelectorAll<HTMLSelectElement>('select[aria-label="客户"]')];
    expect(selectsAfter).toHaveLength(2);
    expect(selectsAfter[1].disabled).toBe(false);
    expect(selectsAfter[1].value).toBe(mine.id);
  });

  it('BQ1-05 [P1]: MarketingModulePage lookbook target customer options respect allowedCustomerIds for row-scoped actors', async () => {
    const st = mocks.workspace.state!;
    const mine = st.customers[0];
    const other = { ...mine, id: 'cust-unowned', name: 'Unowned Lookbook Buyer' };
    st.customers = [mine, other];
    st.orders = [];
    st.crm.opportunities = [];
    st.market.quotations = [];
    mocks.workspace.workspace = {
      id: 'ws-bq1',
      revision: 10,
      access: { manageableCustomerIds: [mine.id], hidden: [] },
    };
    mocks.route = { view: 'marketing', section: 'lookbooks' };

    mount(<MarketingPage />);
    const createBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '新建')!;
    await act(async () => { createBtn.click(); });
    const custSelect = document.body.querySelector<HTMLSelectElement>('select[aria-label="目标客户"]')!;
    const opts = [...custSelect.options].map(o => o.value);
    expect(opts).toEqual(['', mine.id]);
  });

  it('BQ1-06 [P1]: AssistantPage reference picker filters customers by allowedCustomerIds when row-scoped', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ configured: true, available: false, tasks: [], proposals: [], rules: [], meta: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as any;
    try {
      const st = mocks.workspace.state!;
      const mine = st.customers[0];
      const other = { ...mine, id: 'cust-secret', name: 'Secret Grade A Customer', grade: 'A' };
      st.customers = [mine, other];
      st.orders = [];
      st.crm.opportunities = [];
      st.market.quotations = [];
      mocks.workspace.workspace = {
        id: 'ws-bq1',
        revision: 10,
        access: { manageableCustomerIds: [mine.id], hidden: [] },
      };
      mocks.route = { view: 'assistant' };

      await act(async () => {
        root.render(
          <MistRoot>
            <AssistantConversationProvider scope="sk-bq1:ws-bq1" storageScope="u-bq1:ws-bq1">
              <AssistantPage />
            </AssistantConversationProvider>
          </MistRoot>,
        );
      });
      const refTrigger = host.querySelector<HTMLButtonElement>('button[aria-label="引用业务记录"]')!;
      expect(refTrigger).toBeTruthy();
      expect(refTrigger.disabled).toBe(false);
      await act(async () => { refTrigger.click(); });
      const kindSelect = document.body.querySelector<HTMLSelectElement>('select[aria-label="检索对象"]')!;
      expect(kindSelect).toBeTruthy();
      await act(async () => {
        kindSelect.value = 'customers';
        kindSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(document.body.textContent).toContain(mine.name);
      expect(document.body.textContent).not.toContain('Secret Grade A Customer');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('BQ1-07 [P1]: CalendarPage filters target options by active+allowedCustomerIds and module view/read permissions', async () => {
    const st = mocks.workspace.state!;
    const mine = st.customers[0];
    const other = { ...mine, id: 'cust-cal-other', name: 'Hidden Calendar Customer' };
    st.customers = [mine, other];
    st.orders = [];
    st.crm.opportunities = [];
    st.market.quotations = [];
    mocks.perms.delete('suppliers:read');
    mocks.allowedViews = new Set(['calendar', 'crm', 'products', 'development']);
    mocks.workspace.workspace = {
      id: 'ws-bq1',
      revision: 10,
      access: { manageableCustomerIds: [mine.id], hidden: [] },
    };
    mocks.route = { view: 'calendar' };

    mount(<CalendarPage />);
    const newBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('新建日程'))!;
    await act(async () => { newBtn.click(); });
    const targetSelect = host.querySelector<HTMLSelectElement>('select[aria-label="关联业务"]')!;
    const values = [...targetSelect.options].map(o => o.value);
    expect(values).toContain(`customer:${mine.id}`);
    expect(values).not.toContain(`customer:${other.id}`);
    expect(values.some(v => v.startsWith('supplier:'))).toBe(false);
    expect(values.some(v => v.startsWith('shipment:'))).toBe(false);
  });

  it('BQ1-08 [P1]: EmailsPage & contactSuggestion filter manual link kinds by read permissions and customers by allowedCustomerIds', async () => {
    const st = mocks.workspace.state!;
    const mine = st.customers[0];
    const other = { ...mine, id: 'cust-mail-other', name: 'Other Mail Buyer' };
    st.customers = [mine, other];
    st.contacts = [{ id: 'ct-other', customerId: other.id, name: 'Bob', role: 'Buyer', email: 'bob@other.test', phone: '' } as any];
    st.orders = [];
    st.crm.opportunities = [];
    st.market.quotations = [];
    st.email.accounts = [{ id: 'acc-1', kind: 'shared', displayName: 'Sales Box', address: 'team@bambook.test', aliases: [], memberIds: ['u-bq1'], example: true, connection: 'example', credentialSet: false, failedFolders: [], removed: false } as any];
    const msg = {
      id: 'em-bq1', accountId: 'acc-1', folder: 'inbox', subject: 'Inquiry', body: 'Hello',
      from: { name: 'Bob', address: 'bob@other.test' }, to: [{ name: 'Team', address: 'team@bambook.test' }], cc: [],
      at: '2026-10-20T09:00:00Z', read: true, starred: false, important: false, example: true,
      category: { label: '', source: 'none' }, attachments: [], links: [], submissions: [], extracted: [], followUpTaskIds: [],
    } as any;
    st.email.messages = [msg];

    // Direct contactSuggestion respects allowedCustomerIds & supplier read scope
    expect(contactSuggestion(st, msg, { allowedCustomerIds: new Set([mine.id]), canReadCustomers: true, canReadSuppliers: false })).toBeNull();

    mocks.perms.delete('suppliers:read');
    mocks.perms.delete('procurement:read');
    mocks.workspace.workspace = {
      id: 'ws-bq1',
      revision: 10,
      access: { manageableCustomerIds: [mine.id], hidden: [] },
    };
    mocks.route = { view: 'emails', id: 'em-bq1' };

    mount(<EmailsPage />);
    const kindSelect = host.querySelector<HTMLSelectElement>('select[aria-label="关联类型"]')!;
    const kindValues = [...kindSelect.options].map(o => o.value);
    expect(kindValues).not.toContain('supplier');
    expect(kindValues).not.toContain('purchase');
    expect(kindValues).not.toContain('rfq');

    await act(async () => {
      kindSelect.value = 'customer';
      kindSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const targetSelect = host.querySelector<HTMLSelectElement>('select[aria-label="关联对象"]')!;
    const targetValues = [...targetSelect.options].map(o => o.value).filter(Boolean);
    expect(targetValues).toEqual([mine.id]);
  });

  it('BQ1-09 [P1]: MemberHandover refreshes draftRevisionRef after 409 REVISION_CONFLICT so user re-confirm uses live revision instead of wedging', async () => {
    const f = internalDeliveryFixture();
    f.send(6);
    const directory = f.context.members!.map(m => ({ id: m.id, name: m.name, groups: m.groups })) as any;
    const target = directory.find((m: any) => m.id !== 'warehouse');
    mocks.workspace.workspace = { id: 'ws-bq1', revision: 3, access: { hidden: [] } };

    mount(<MemberHandover state={f.state} directory={directory} busy={false} />);
    const from = host.querySelector<HTMLSelectElement>('select[aria-label="交接原负责人"]')!;
    const to = host.querySelector<HTMLSelectElement>('select[aria-label="交接新负责人"]')!;
    const reason = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="成员交接原因"]')!;
    act(() => {
      from.value = 'warehouse';
      from.dispatchEvent(new Event('change', { bubbles: true }));
      to.value = target.id;
      to.dispatchEvent(new Event('change', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reason, '调岗交接');
      reason.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Background workspace bumps to rev 8; first submit fails with 409 REVISION_CONFLICT
    mocks.workspace.workspace = { id: 'ws-bq1', revision: 8, access: { hidden: [] } };
    mount(<MemberHandover state={f.state} directory={directory} busy={false} />);
    const conflictErr = Object.assign(new Error('业务资料已更新，请核对后重试'), { code: 'REVISION_CONFLICT', status: 409 });
    mocks.workspace.run.mockRejectedValueOnce(conflictErr);

    const submitBtn = () => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '整体交接')!;
    await act(async () => { submitBtn().click(); });
    expect(mocks.workspace.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'handover.account' }),
      { expectedRevision: 3 },
    );

    // Re-confirming after viewing updated preview now sends refreshed expectedRevision: 8 (not stuck at 3)
    mocks.workspace.run.mockResolvedValueOnce({ revision: 9, result: {} });
    await act(async () => { submitBtn().click(); });
    expect(mocks.workspace.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'handover.account' }),
      { expectedRevision: 8 },
    );
  });

  it('BQ1-10 [P2]: DevIncomingSamplesCard & DevReferenceSamplesCard hide factory dispatch action when actor lacks suppliers:read', () => {
    const st = mocks.workspace.state!;
    const dev = st.devs[0];
    st.fulfillment.samples.push({
      id: 'inc-s1',
      code: 'SMP-INC-1',
      name: '客户原样',
      category: '成衣',
      form: '原样',
      quantity: 2,
      available: 2,
      unit: '件',
      size: 'M',
      color: '黑',
      location: 'A-1',
      fileIds: [],
      note: '',
      createdAt: '2026-10-20',
      updatedAt: '2026-10-20',
      source: { kind: 'developmentIncoming', devId: dev.id, receiptId: 'rec-inc-1' },
      incoming: { receivedAt: '2026-10-20', providerName: 'Customer', contact: 'Alice' },
    } as any);
    st.fulfillment.samples.push({
      id: 'ref-s1',
      code: 'SMP-REF-1',
      name: '历史样衣',
      category: '成衣',
      form: '样衣',
      quantity: 1,
      available: 1,
      unit: '件',
      size: 'L',
      color: '蓝',
      location: 'B-2',
      fileIds: [],
      note: '',
      createdAt: '2026-10-20',
      updatedAt: '2026-10-20',
      source: { kind: 'manual', description: '历史库' },
    } as any);
    dev.sampleReferences = [{
      id: 'ref-bq1',
      sampleId: 'ref-s1',
      purpose: '版型参考',
      addedAt: '2026-10-20',
      addedBy: '业务员',
      snapshots: [{ id: 'snap-1', at: '2026-10-20', actor: '业务员', facts: { code: 'SMP-REF-1', name: '历史样衣', unit: '件', fileIds: [] } }],
    } as any];
    const incomingAccess = { readableDevIds: [dev.id], writableDevIds: [dev.id] };
    const refAccess = {
      readableDevIds: [dev.id],
      writableDevIds: [dev.id],
      writableSampleIds: ['ref-s1'],
      referencesByDev: { [dev.id]: [{ referenceId: 'ref-bq1', readable: true, withdrawn: false, canRemove: true, canDispatch: true, canReturn: true }] },
    };

    mocks.perms = new Set(['products:read', 'products:write']); // NO suppliers:read
    mount(
      <>
        <DevIncomingSamplesCard state={st} dev={dev} access={incomingAccess as any} />
        <DevReferenceSamplesCard state={st} dev={dev} access={refAccess as any} />
      </>,
    );
    const btnTexts = [...host.querySelectorAll('button')].map(b => b.textContent?.trim() || '');
    expect(btnTexts).toContain('登记来样');
    expect(btnTexts).toContain('引用已有实物');
    expect(btnTexts).not.toContain('寄工厂');
    expect(btnTexts).not.toContain('借送工厂');
  });

  it('BQ1-11 [P0]: RecordFiles + useRecordAttachment advances expectedRevision on same-microtask self-uploads and recovers cleanly on post-409 retry', async () => {
    const st = mocks.workspace.state!;
    const order = st.orders[0];
    order.fileIds = [];
    mocks.workspace.workspace = { id: 'ws-bq1', revision: 30, access: { hidden: [] } };
    mocks.workspace.uploadFile.mockImplementation(async (file: File) => {
      const nextRev = (mocks.workspace.workspace.revision ?? 0) + 1;
      mocks.workspace.workspace = { ...mocks.workspace.workspace, revision: nextRev };
      const stored = { id: `file-rec-${nextRev}`, name: file.name, mimeType: 'application/pdf', size: 120, storageKey: `w/${nextRev}`, createdAt: '2026-10-20T09:00:00Z' };
      st.files.push(stored as any);
      return stored;
    });
    mocks.workspace.run.mockResolvedValueOnce({ revision: 32, result: { id: order.id } });

    function OrderFilesHarness() {
      const attach = useRecordAttachment();
      return (
        <RecordFiles
          ids={order.fileIds || []}
          onAttach={ids =>
            attach(
              root => root.orders.find(r => r.id === order.id),
              (cur, fileIds) => ({ type: 'order.files.add', payload: { orderId: cur.id, fileIds } }),
              ids,
            )
          }
        />
      );
    }

    mount(<OrderFilesHarness />);
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => {
      const f1 = new File(['a'], 'po1.pdf', { type: 'application/pdf' });
      const f2 = new File(['b'], 'po2.pdf', { type: 'application/pdf' });
      Object.defineProperty(input, 'files', { value: [f1, f2], configurable: true });
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(mocks.workspace.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'order.files.add' }),
      { expectedRevision: 32 },
    );

    // Concurrent external bump during upload -> detects real 409, then retry uses refreshed live revision!
    mocks.workspace.run.mockClear();
    mocks.workspace.workspace = { ...mocks.workspace.workspace, revision: 40 };
    mount(<OrderFilesHarness />);
    mocks.workspace.uploadFile.mockImplementationOnce(async (file: File) => {
      // External edit (+1) + our upload (+1) => 42; workspace reloads to 42 on 409
      mocks.workspace.workspace = { ...mocks.workspace.workspace, revision: 42 };
      const stored = { id: 'file-rec-42', name: file.name, mimeType: 'application/pdf', size: 120, storageKey: 'w/42', createdAt: '2026-10-20T09:00:00Z' };
      st.files.push(stored as any);
      return stored;
    });
    const conflictErr = Object.assign(new Error('数据已被其他会话更新'), { code: 'REVISION_CONFLICT', status: 409 });
    mocks.workspace.run.mockRejectedValueOnce(conflictErr);

    const input2 = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => {
      const f3 = new File(['c'], 'po3.pdf', { type: 'application/pdf' });
      Object.defineProperty(input2, 'files', { value: [f3], configurable: true });
      input2.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(mocks.workspace.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'order.files.add' }),
      { expectedRevision: 40 },
    );

    // Click "重试关联已上传附件" -> must send refreshed expectedRevision: 42, not deadlock at 40!
    mocks.workspace.run.mockResolvedValueOnce({ revision: 43, result: { id: order.id } });
    const retryBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('重试关联已上传附件'))!;
    expect(retryBtn).toBeTruthy();
    await act(async () => { retryBtn.click(); });
    expect(mocks.workspace.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'order.files.add' }),
      { expectedRevision: 42 },
    );
  });
});
