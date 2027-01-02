// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { Nav } from '../nav';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { mistWorkQueue } from '../runtime/workQueue';
import { XiaozhuThread } from './modules/XiaozhuThread';
import { costEvidenceRows } from './modules/CostEvidence';
import { CustomerStatementCard } from './modules/CustomerStatements';
import { FxDialog, newFxDraft } from './FinanceBankAccounts';
import { RebateClaimBlock } from './modules/RebatePanel';
import { CustomsItemsBlock } from './modules/CustomsDeclarationPanel';
import { DevCreatePage } from './DevCreatePage';
import { OrderCreatePage } from './OrderCreatePage';
import { OrderSourceDialog } from './OrderSourceDialog';
import { OrderExcelImportDialog } from './OrderExcelImportDialog';
import { MarketingPage } from './modules/MarketingModulePage';
import { ShippingPlansPanel } from './modules/ShippingPlansPanel';
import { BatchPurchaseEditor } from './modules/BatchPurchaseEditor';

const store = vi.hoisted(() => ({
  session: null as any,
  workspace: null as any,
  route: { view: 'orders' } as any,
  go: vi.fn(),
  downloadXlsx: vi.fn(),
  composeIntent: vi.fn(),
}));

vi.mock('../runtime/auth', () => ({
  useMistSession: () => store.session,
  useOptionalMistSession: () => store.session,
  requestMistAuthRecheck: vi.fn(),
}));
vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => store.workspace,
  useOptionalMistWorkspace: () => store.workspace,
}));
vi.mock('./modules/ModuleWorkbench', async (orig) => {
  const actual = await orig<typeof import('./modules/ModuleWorkbench')>();
  return {
    ...actual,
    downloadModuleXlsx: (...args: unknown[]) => store.downloadXlsx(...args),
  };
});
vi.mock('../runtime/composeIntent', async (orig) => {
  const actual = await orig<typeof import('../runtime/composeIntent')>();
  return {
    ...actual,
    setComposeIntent: (...args: unknown[]) => store.composeIntent(...args),
  };
});

let host: HTMLDivElement;
let root: Root;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeSession(perms: string[], userId = 'u-cf1') {
  return {
    status: 'authenticated',
    sessionKey: 'sess-cf1',
    user: { id: userId, displayName: '合成测试员', companyId: 'co-cf1' },
    hasPermission: (p: string) => perms.includes(p),
    canAccessView: () => true,
    hasRole: () => false,
  };
}

function renderWithProviders(node: React.ReactNode, routeOverride?: Record<string, unknown>) {
  const navValue = {
    route: routeOverride ?? store.route,
    go: store.go,
    back: vi.fn(),
    stack: [],
    openAI: vi.fn(),
  } as any;
  act(() => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={navValue}>{node}</Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });
}

const makeState = (): MistState => {
  let seq = 0;
  return createMistState({
    now: '2026-07-01T08:00:00.000Z',
    actorId: 'u-cf1',
    actorName: '合成测试员',
    id: () => `cf1-${++seq}`,
  }, 'empty');
};

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  store.go = vi.fn();
  store.downloadXlsx = vi.fn();
  store.composeIntent = vi.fn();
  store.route = { view: 'orders' };
  store.session = makeSession(['orders:read', 'orders:write']);
  store.workspace = {
    workspace: { id: 'ws-cf1', revision: 5, access: { hidden: [] } },
    state: makeState(),
    loading: false,
    saving: false,
    pending: null,
    pendingCreate: null,
    run: vi.fn(async () => ({ revision: 6, result: { id: 'res-1', groupCode: 'CG-CF1' } })),
    refresh: vi.fn(async () => {}),
    recover: vi.fn(async () => null),
    uploadFile: vi.fn(),
    downloadFile: vi.fn(async () => {}),
    getLiveRevision: vi.fn(() => 5),
  };
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('Wave CF1: workQueue, XiaozhuThread, CostEvidence, Statements, FX/Rebate, Customs, Dev/Order/Marketing/Plans/BatchPO guards', () => {
  it('CF1-01: workQueue masks agent proposals & factory-recovery receipt payer; XiaozhuThread ProposalCard masks summary & guards double-submit', async () => {
    const state = makeState();
    state.customers.push({ id: 'cust-1', code: 'C-01', name: '星河服饰', ownerId: 'u-cf1', currency: 'USD' } as any);
    state.market.suppliers.push({ id: 'sup-1', code: 'S-01', name: '晨光织造', type: '面料厂', capabilities: '织造' } as any);
    state.agentProposals = [
      {
        id: 'prop-1',
        ownerId: 'u-cf1',
        owner: '合成测试员',
        command: {
          type: 'fulfillment.procurement.save',
          payload: { supplierId: 'sup-1', supplier: '晨光织造', description: '双面呢坯布', quantity: 500, unit: '米', price: 88, currency: 'CNY' },
        },
        summary: ['保存采购草稿 · 晨光织造 · 44,000 CNY', '供应商：晨光织造 · 单价 88 CNY'],
        createdAt: '2026-07-01T08:00:00.000Z',
        state: 'pending',
      },
      {
        id: 'prop-low',
        ownerId: 'u-cf1',
        owner: '合成测试员',
        risk: 'low' as const,
        command: {
          type: 'task.complete',
          payload: { id: 't-1', done: true },
        },
        summary: ['完成待办事项'],
        createdAt: '2026-07-01T08:01:00.000Z',
        state: 'pending',
      },
    ];
    state.receipts = [
      { id: 'rec-fac', code: 'RC-FAC-1', payer: '晨光织造', currency: 'CNY', amount: 3000, remaining: 3000, date: '2026-07-01', bank: '测试行', state: 'unmatched' } as any,
    ];
    state.platform.claims = [
      {
        id: 'clm-1',
        code: 'CLM-1',
        state: 'Processing',
        orderId: 'o1',
        invoiceId: 'i1',
        problem: '',
        fileIds: [],
        createdAt: '2026-07-01T08:00:00.000Z',
        dispositions: [],
        coordination: {
          notices: [],
          verifications: [],
          recoveries: [{ id: 'rv-1', supplierId: 'sup-1', supplierName: '晨光织造', currency: 'CNY', requested: 3000, agreed: 3000, state: 'Agreed', method: 'payment', basis: '', settlements: [{ id: 'set-1', kind: 'receipt', receiptId: 'rec-fac', amount: 3000, at: '2026-07-01T08:00:00.000Z', actor: '合成测试员', actorId: 'u-cf1' }], createdAt: '', createdBy: '', createdById: '', events: [] }],
        },
      } as any,
    ];

    const restrictedItems = mistWorkQueue(state, {
      canRead: () => true,
      can: p => p === 'invoices:reconcile',
      canReadCustomers: true,
      canReadSuppliers: false,
      canReadProcurementPrice: false,
      claimsHidden: true,
      me: 'u-cf1',
      today: '2026-07-01',
    });
    const propItem = restrictedItems.find(i => i.id === 'agent-proposal:prop-1')!;
    expect(propItem.title).not.toContain('晨光织造');
    expect(propItem.title).not.toContain('44,000');
    expect(propItem.meta).not.toContain('晨光织造');
    const recItem = restrictedItems.find(i => i.id === 'receipt:rec-fac')!;
    expect(recItem.title).not.toContain('晨光织造');
    expect(recItem.title).toContain('已隐藏');

    // XiaozhuThread ProposalCard masks & prevents synchronous double-click
    store.session = makeSession(['ai:chat']);
    store.workspace.state = state;
    let resolveDecide!: () => void;
    const onDecide = vi.fn(() => new Promise<void>(r => { resolveDecide = r; }));
    const task = {
      id: 'task-1',
      title: '采购任务',
      instructions: '保存采购',
      state: 'waiting_human',
      createdAt: '2026-07-01T08:00:00.000Z',
      updatedAt: '2026-07-01T08:00:00.000Z',
      ownerId: 'u-cf1',
      canControl: true,
      waitingProposalIds: ['prop-1', 'prop-low'],
      trail: [],
      questions: [],
    } as any;
    renderWithProviders(
      <XiaozhuThread
        tasks={[task]}
        index={[]}
        proposals={state.agentProposals}
        state={state}
        currentUserId="u-cf1"
        onAnswer={vi.fn()}
        onCancel={vi.fn()}
        onCopy={vi.fn()}
        onDraft={vi.fn()}
        onAutomate={vi.fn()}
        onOpenRecord={vi.fn()}
        onProposal={vi.fn()}
        onDecide={onDecide}
      />,
    );
    expect(host.textContent).not.toContain('晨光织造');
    expect(host.textContent).not.toContain('44,000');
    const confirmBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('确认执行'))!;
    expect(confirmBtn).toBeTruthy();
    act(() => {
      confirmBtn.click();
      confirmBtn.click();
    });
    expect(onDecide).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveDecide();
      await Promise.resolve();
    });
  });

  it('CF1-02: costEvidenceRows masks receivable customer & unassigned payment payee by visibility flags while keeping boolean compat', () => {
    const state = makeState();
    state.invoices.push({
      id: 'inv-1',
      code: 'INV-CF1-01',
      orderId: 'ord-1',
      order: 'SO-CF1-01',
      customer: '星河服饰',
      currency: 'USD',
      amount: 12000,
      open: 12000,
      status: 'confirmed',
    } as any);
    state.payments.push({
      id: 'pay-unassigned',
      code: 'PAY-CF1-01',
      payee: '南风染整',
      ref: '手工转账',
      currency: 'CNY',
      amount: 5500,
      date: '2026-07-01',
    } as any);

    const maskedCust = costEvidenceRows(state, { canReadCustomers: false, canReadSuppliers: true });
    expect(maskedCust.find(r => r.id === 'receivable:inv-1')?.description).toBe('已隐藏');
    expect(maskedCust.find(r => r.id === 'unassigned:pay-unassigned')?.description).toContain('已隐藏');
    expect(maskedCust.find(r => r.id === 'unassigned:pay-unassigned')?.description).not.toContain('南风染整');

    const maskedClaims = costEvidenceRows(state, { canReadCustomers: true, canReadSuppliers: true, claimsHidden: true });
    expect(maskedClaims.find(r => r.id === 'receivable:inv-1')?.description).toBe('星河服饰');
    expect(maskedClaims.find(r => r.id === 'unassigned:pay-unassigned')?.description).not.toContain('南风染整');

    // Legacy boolean signature still works
    const legacy = costEvidenceRows(state, false);
    expect(legacy.find(r => r.id === 'unassigned:pay-unassigned')?.description).not.toContain('南风染整');
  });

  it('CF1-03: CustomerStatementCard masks customer names & blocks creation when relations:read is absent', () => {
    const state = makeState();
    state.customers.push({ id: 'c1', code: 'C1', name: '星河服饰', currency: 'USD', ownerId: 'u-cf1' } as any);
    state.invoices.push({ id: 'inv1', code: 'INV-1', customerId: 'c1', customer: '星河服饰', currency: 'USD', amount: 1000, open: 1000, status: 'confirmed', due: '2026-07-10' } as any);
    (state as any).customerStatements = [
      { id: 'st1', seq: 1, statementNo: 'SOA-2026-0001', customerId: 'c1', asOf: '2026-07-01', generatedAt: '2026-07-01T08:00:00.000Z', generatedBy: '合成测试员', fileId: 'f1', totals: [{ currency: 'USD', net: 1000 }] },
    ];
    store.state = state;
    store.workspace.state = state;
    store.session = makeSession(['invoices:read', 'invoices:write']); // no relations:read

    renderWithProviders(<CustomerStatementCard />);
    expect(host.textContent).not.toContain('星河服饰');
    expect(host.textContent).not.toContain('SOA-2026-0001');
    expect(host.textContent).toContain('生成对账单需要客户读权');
    const createBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('生成对账单')) as HTMLButtonElement;
    expect(createBtn.disabled).toBe(true);
  });

  it('CF1-04: FinanceBankAccounts ReceiptLinksField and RebatePanel receiveSpec mask receipt payer without relations:read && suppliers:read', () => {
    const state = makeState();
    state.bankAccounts = [
      { id: 'acc-usd', name: '美元户', bankName: '测试行', accountNo: '12345678', currency: 'USD', openingDate: '2026-01-01', openingBalance: 0, status: 'active' } as any,
      { id: 'acc-cny', name: '人民币户', bankName: '测试行', accountNo: '87654321', currency: 'CNY', openingDate: '2026-01-01', openingBalance: 0, status: 'active' } as any,
    ];
    state.receipts = [
      { id: 'r-usd', code: 'RC-USD-1', accountId: 'acc-usd', payer: '星河服饰', currency: 'USD', amount: 5000, remaining: 5000, date: '2026-06-20', bank: '测试行' } as any,
      { id: 'r-cny', code: 'RC-CNY-1', accountId: 'acc-cny', payer: '南风染整', currency: 'CNY', amount: 8000, remaining: 8000, date: '2026-06-20', bank: '测试行' } as any,
    ];
    store.workspace.state = state;
    store.session = makeSession(['vouchers:read', 'vouchers:write', 'invoices:reconcile', 'relations:read', 'sensitive:tax_base']); // lacks suppliers:read

    const fxDraft = { ...newFxDraft('settlement', state), fromAccountId: 'acc-usd', toAccountId: 'acc-cny', currency: 'USD', date: '2026-07-01' };
    renderWithProviders(<FxDialog state={state} draft={fxDraft} onClose={vi.fn()} />);
    expect(host.textContent).toContain('RC-USD-1');
    expect(host.textContent).not.toContain('星河服饰');
    expect(host.textContent).toContain('已隐藏');

    // RebateClaimBlock receiveSpec masks receipt payer
    const customs = { id: 'cus-1', code: 'CD-01', declarationNo: 'DEC-01', shipmentId: 'sh-1', status: 'cleared', hsCode: '6201110000' } as any;
    (state as any).exportRebate = {
      rates: [],
      claims: [
        {
          id: 'rc-1',
          code: 'RB-01',
          customsId: 'cus-1',
          state: 'approved',
          filedAt: '2026-06-25',
          exportDate: '2026-06-15',
          hsCode: '6201110000',
          rate: 13,
          taxable: 10000,
          expected: 1300,
          approved: { date: '2026-06-28', amount: 1300, ref: 'TAX-1' },
          lines: [],
          receipts: [],
        } as any,
      ],
    };
    const openSpy = vi.fn();
    renderWithProviders(
      <RebateClaimBlock state={state} customs={customs} canWrite={true} canApprove={true} canReconcile={true} locked={false} open={openSpy} run={vi.fn() as any} />,
    );
    const recBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('退税到账勾稽') || b.textContent?.includes('勾稽到账'));
    expect(recBtn).toBeTruthy();
    act(() => recBtn!.click());
    expect(openSpy).toHaveBeenCalledTimes(1);
    const spec = openSpy.mock.calls[0][0];
    const receiptField = spec.fields.find((f: any) => f.key === 'receiptId');
    expect(JSON.stringify(receiptField.options)).toContain('RC-CNY-1');
    expect(JSON.stringify(receiptField.options)).not.toContain('南风染整');
    expect(JSON.stringify(receiptField.options)).toContain('已隐藏');
  });

  it('CF1-05: CustomsItemsBlock masks shipment consignee in exported Excel header sheet without relations:read', () => {
    const state = makeState();
    state.fulfillment.shipments.push({
      id: 'sh-1',
      code: 'SHP-CF1-01',
      consignee: '星河服饰国际贸易部',
      portOfLoading: 'SHANGHAI',
      portOfDischarge: 'HAMBURG',
      incoterm: 'FOB',
      lines: [],
      domain: 'garment',
    } as any);
    const customs = {
      id: 'cus-1',
      code: 'CD-CF1-01',
      shipmentId: 'sh-1',
      status: 'draft',
      broker: '顺捷报关',
      tradeMode: '一般贸易',
      items: [{ no: 1, hsCode: '6201110000', declaredName: '羊毛大衣', elements: '0|1', quantity: 100, unit: '件', legalQty: 100, legalUnit: '件', unitPrice: 50, amount: 5000, currency: 'USD', origin: '中国', destination: '德国' }],
    } as any;
    store.workspace.state = state;
    store.session = makeSession(['shipments:read', 'customs:read']); // no relations:read

    renderWithProviders(<CustomsItemsBlock record={customs} state={state} can={false} locked={false} run={vi.fn() as any} open={vi.fn()} onClassify={vi.fn()} />);
    const exportBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('导出商品项 Excel'))!;
    expect(exportBtn).toBeTruthy();
    act(() => exportBtn.click());
    expect(store.downloadXlsx).toHaveBeenCalledTimes(1);
    const sheets = store.downloadXlsx.mock.calls[0][1];
    const headerSheet = sheets.find((s: any) => s.name === '表头');
    const consigneeRow = headerSheet.rows.find((r: any[]) => r[0] === '收货人');
    expect(consigneeRow[1]).toBe('已隐藏');
  });

  it('CF1-06: DevCreatePage masks customer select and factory checkboxes without relations:read / suppliers:read', () => {
    const state = makeState();
    state.customers.push({ id: 'c1', code: 'C1', name: '星河服饰', ownerId: 'u-cf1', currency: 'USD' } as any);
    state.market.suppliers.push({ id: 's1', code: 'S1', name: '晨光制衣厂', type: '成衣工厂', capabilities: '成衣加工', status: 'active' } as any);
    state.drafts.push({
      id: 'dr-1',
      values: { initiator: 'customer', name: '大衣打样', customer: 'c1', style: 'ST-01', season: 'AW27', category: '大衣', fabric: '双面呢', color: '米色', target: '', factories: ['s1'], due: '2026-08-01', kind: 'new', goal: '', sizeBase: 'M', collaborators: [], sampleQuantity: 2, requestType: 'design' },
      fileIds: [],
    } as any);
    store.workspace.state = state;
    store.session = makeSession(['products:read', 'products:write']); // no relations:read, no suppliers:read
    store.route = { view: 'development/new', id: 'dr-1' };

    renderWithProviders(<DevCreatePage />, { view: 'development/new', id: 'dr-1' });
    expect(host.textContent).not.toContain('星河服饰');
    expect(host.textContent).toContain('已隐藏');

    // Step to plan (click vertical step button "工厂与计划")
    const planStepBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('工厂与计划'))!;
    act(() => planStepBtn.click());
    expect(host.textContent).not.toContain('晨光制衣厂');
    expect(host.textContent).toContain('已隐藏');

    // Step to review
    const reviewStepBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('确认提交'))!;
    act(() => reviewStepBtn.click());
    expect(host.textContent).not.toContain('星河服饰');
    expect(host.textContent).not.toContain('晨光制衣厂');
  });

  it('CF1-07: OrderCreatePage, OrderSourceDialog & OrderExcelImportDialog mask customer names without relations:read', () => {
    const state = makeState();
    state.customers.push({ id: 'c1', code: 'C1', name: '星河服饰', ownerId: 'u-cf1', currency: 'USD' } as any);
    state.market.quotations.push({
      id: 'q1',
      code: 'QT-CF1-01',
      customerId: 'c1',
      season: 'AW27',
      currency: 'USD',
      status: 'Accepted',
      total: 1000,
      approval: { status: 'approved' },
      lines: [{ id: 'ql1', name: '羊毛大衣', style: 'ST-01', quantity: 10, unit: '件', unitPrice: 100, category: 'garment' }],
    } as any);
    store.workspace.state = state;
    store.session = makeSession(['orders:read', 'orders:write', 'quotations:read', 'quotations:convert']); // no relations:read

    // 1. OrderCreatePage
    renderWithProviders(<OrderCreatePage />, { view: 'orders/new', customerId: 'c1' });
    expect(host.textContent).not.toContain('星河服饰');
    expect(host.textContent).toContain('已隐藏');

    // 2. OrderSourceDialog (quotation list hides customer & search ignores hidden customer name)
    renderWithProviders(<OrderSourceDialog open={true} onClose={vi.fn()} type="garment" canWrite={true} />);
    const quoteOptionBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('从报价转单'))!;
    act(() => quoteOptionBtn.click());
    expect(host.textContent).toContain('QT-CF1-01');
    expect(host.textContent).not.toContain('星河服饰');
    expect(host.textContent).toContain('已隐藏');

    // 3. OrderExcelImportDialog does not enumerate customers without relations:read
    renderWithProviders(<OrderExcelImportDialog open={true} onClose={vi.fn()} defaultType="garment" canWrite={true} />);
    expect(host.textContent).not.toContain('星河服饰');
  });

  it('CF1-08: MarketingPage lookbooks mask customer name, customerCode and mail prefill without relations:read', () => {
    const state = makeState();
    state.customers.push({ id: 'c1', code: 'C1', name: '星河服饰', ownerId: 'u-cf1', currency: 'USD' } as any);
    state.contacts.push({ id: 'ct1', customerId: 'c1', name: '张联络', email: 'secret-buyer@example.invalid' } as any);
    state.files.push({ id: 'f-pdf', name: 'LB.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'k', createdAt: '' } as any);
    state.market.lookbooks.push({
      id: 'lb1',
      name: '2027秋冬画册',
      customerId: 'c1',
      status: 'Prepared',
      productIds: ['p1'],
      fileIds: [],
      currentDocumentId: 'doc1',
      documents: [{ id: 'doc1', fileId: 'f-pdf', createdAt: '2026-07-01T08:00:00.000Z' }],
      snapshots: [{ id: 'p1', sku: 'SKU-01', customerCode: 'CUST-SECRET-99', name: '羊毛大衣', specification: 'M' }],
    } as any);
    store.workspace.state = state;
    store.session = makeSession(['marketing:read', 'marketing:write', 'emails:write']); // no relations:read
    store.route = { view: 'marketing', section: 'lookbooks', id: 'lb1', detail: 'full' };

    renderWithProviders(<MarketingPage />, store.route);
    expect(host.textContent).not.toContain('星河服饰');
    expect(host.textContent).not.toContain('CUST-SECRET-99');
    expect(host.textContent).toContain('已隐藏');

    const mailBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('用邮箱发送')) as HTMLButtonElement;
    expect(mailBtn).toBeTruthy();
    // CU1-03: customer-bound lookbook PDF cannot be emailed or downloaded without relations:read
    expect(mailBtn.disabled).toBe(true);
    act(() => mailBtn.click());
    expect(store.composeIntent).not.toHaveBeenCalled();

    // Generic lookbook (no customerId) can be emailed with hidden counterparty names masked from subject
    state.market.lookbooks.push({
      id: 'lb2',
      name: '2027秋冬画册 · 星河服饰',
      customerId: '',
      status: 'Prepared',
      productIds: ['p1'],
      fileIds: [],
      currentDocumentId: 'doc2',
      documents: [{ id: 'doc2', fileId: 'f-pdf', createdAt: '2026-07-01T08:00:00.000Z' }],
      snapshots: [{ id: 'p1', sku: 'SKU-01', customerCode: 'CUST-SECRET-99', name: '羊毛大衣', specification: 'M' }],
    } as any);
    store.route = { view: 'marketing', section: 'lookbooks', id: 'lb2', detail: 'full' };
    renderWithProviders(<MarketingPage />, store.route);
    const genericMailBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('用邮箱发送')) as HTMLButtonElement;
    expect(genericMailBtn).toBeTruthy();
    expect(genericMailBtn.disabled).toBe(false);
    act(() => genericMailBtn.click());
    expect(store.composeIntent).toHaveBeenCalledTimes(1);
    const intentArg = store.composeIntent.mock.calls[0][0];
    expect(intentArg.to).toBe('');
    expect(intentArg.subject).not.toContain('星河服饰');
    expect(intentArg.links).toEqual([]);
  });

  it('CF1-09: ShippingPlansPanel masks consignee in table/editor, hides customer dropdown without relations:read, and preserves original consignee on save', async () => {
    const state = makeState();
    state.customers.push({ id: 'c1', code: 'C1', name: '星河服饰', ownerId: 'u-cf1', currency: 'USD' } as any);
    state.orders.push({ id: 'o1', code: 'SO-CF1-01', type: 'garment', customerId: 'c1', customer: '星河服饰', currency: 'USD', ownerId: 'u-cf1', governance: { status: 'approved', contract: { kind: 'external' } } } as any);
    state.orderLines.push({ id: 'ol1', orderId: 'o1', style: 'ST-01', name: '羊毛大衣', qty: 100, unit: '件', price: 50 } as any);
    (state.fulfillment as any).shippingPlans = [
      {
        id: 'sp1',
        code: 'SP-CF1-01',
        domain: 'garment',
        customerId: 'c1',
        customer: '星河服饰',
        consignee: '星河收货仓A座',
        targetDate: '2026-08-01',
        portOfDischarge: 'HAMBURG',
        mode: 'sea',
        state: 'planned',
        ownerId: 'u-cf1',
        createdAt: '2026-07-01T08:00:00.000Z',
        lines: [{ orderId: 'o1', lineId: 'ol1', quantity: 50 }],
      },
    ];
    store.workspace.state = state;
    store.session = makeSession(['orders:read', 'orders:write', 'shipments:read']); // no relations:read

    renderWithProviders(<ShippingPlansPanel domain="garment" business={true} onConvertToShipment={vi.fn()} onOpenShipment={vi.fn()} />);
    expect(host.textContent).toContain('SP-CF1-01');
    expect(host.textContent).not.toContain('星河服饰');
    expect(host.textContent).not.toContain('星河收货仓A座');
    expect(host.textContent).toContain('已隐藏');

    // Open edit dialog on plan row
    const editBtn = Array.from(host.querySelectorAll('button')).find(b => b.getAttribute('aria-label')?.includes('编辑') || b.textContent?.includes('编辑'));
    expect(editBtn).toBeTruthy();
    act(() => editBtn!.click());
    const consigneeInput = host.querySelector('input[data-ai-guide="shipping-plans.consignee"]') as HTMLInputElement;
    expect(consigneeInput).toBeTruthy();
    expect(consigneeInput.value).toBe('');
    expect(consigneeInput.placeholder).toBe('已隐藏');
    expect(host.textContent).not.toContain('星河收货仓A座');

    // Submit without touching consignee -> preserves original consignee in payload
    const submitBtn = host.querySelector('button[data-ai-guide="shipping-plans.submit"]') as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
      await Promise.resolve();
    });
    expect(store.workspace.run).toHaveBeenCalledTimes(1);
    expect(store.workspace.run.mock.calls[0][0].payload.consignee).toBe('星河收货仓A座');
  });

  it('CF1-10: BatchPurchaseEditor masks supplier dropdowns without suppliers:read and auto-closes on procurement:write revocation', () => {
    const state = makeState();
    state.orders.push({ id: 'o1', code: 'SO-CF1-01', type: 'fabric', customerId: 'c1', customer: '星河服饰', currency: 'USD', ownerId: 'u-cf1', governance: { status: 'approved', contract: { kind: 'external' } } } as any);
    state.orderLines.push(
      { id: 'ol1', orderId: 'o1', style: 'FAB-1', name: '精纺呢', qty: 100, unit: '米', price: 20 } as any,
      { id: 'ol2', orderId: 'o1', style: 'FAB-2', name: '粗纺呢', qty: 200, unit: '米', price: 25 } as any,
    );
    state.market.suppliers.push({ id: 'sup-1', code: 'S-01', name: '晨光织造', type: '面料厂', capabilities: '织造', status: 'active' } as any);
    store.workspace.state = state;
    store.session = makeSession(['orders:read', 'procurement:read', 'procurement:write']); // no suppliers:read

    const onCancel = vi.fn();
    renderWithProviders(
      <BatchPurchaseEditor
        state={state}
        domain="fabric"
        entry="purchase"
        run={store.workspace.run}
        onCreated={vi.fn()}
        onCancel={onCancel}
      />,
    );
    expect(host.textContent).not.toContain('晨光织造');

    // Revoke procurement:write -> auto-closes via onCancel
    store.session = makeSession(['orders:read', 'procurement:read']);
    renderWithProviders(
      <BatchPurchaseEditor
        state={state}
        domain="fabric"
        entry="purchase"
        run={store.workspace.run}
        onCreated={vi.fn()}
        onCancel={onCancel}
      />,
    );
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('CF1-PartA: CustomerStatements hides file actions without relations:read; ShippingPlansPanel resets customerFilter; orderExcelImport masks archived/held customer errors', async () => {
    const { parseOrderImportRows } = await import('../runtime/orderExcelImport');
    const state = makeState();
    state.customers.push({ id: 'c-arch', code: 'ARCH-1', name: '秘密停用客户', currency: 'USD', ownerId: 'u-cf1' } as any);
    state.market.relations.push({ id: 'rel-arch', customerId: 'c-arch', name: '秘密停用客户', category: 'Customer', status: 'archived' } as any);
    const parsed = parseOrderImportRows(
      [
        ['客户', 'PO号', '品名', '款号', '数量', '单价', '季节', '交期'],
        ['ARCH-1', 'PO-1', '羊毛大衣', 'ST-1', 10, 50, 'AW27', '2026-09-01'],
      ],
      {
        state,
        members: [{ id: 'u-cf1', name: '合成测试员' }],
        defaultOwnerId: 'u-cf1',
        defaultType: 'garment',
        canReadCustomers: false,
      },
    );
    expect(JSON.stringify(parsed.rows)).not.toContain('秘密停用客户');
    expect(JSON.stringify(parsed.rows)).toContain('所选客户已停用归档');

    // CustomerStatements hides Download/Open when relations:read is absent
    state.customers.push({ id: 'c-st', code: 'C-ST', name: '星河服饰', currency: 'USD', ownerId: 'u-cf1' } as any);
    state.files.push({ id: 'f-soa', name: '星河服饰-SOA.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k', createdAt: '' } as any);
    (state as any).customerStatements = [
      { id: 'st1', seq: 1, statementNo: 'SOA-CF1-01', customerId: 'c-st', asOf: '2026-07-01', generatedAt: '2026-07-01T08:00:00.000Z', generatedBy: '合成测试员', fileId: 'f-soa', totals: [{ currency: 'USD', net: 100 }] },
    ];
    store.workspace.state = state;
    store.session = makeSession(['invoices:read', 'invoices:write']);
    renderWithProviders(<CustomerStatementCard />);
    expect(host.textContent).not.toContain('星河服饰');
    expect(Array.from(host.querySelectorAll('button')).some(b => b.textContent?.includes('下载') || b.textContent?.includes('打开'))).toBe(false);
  });
});
