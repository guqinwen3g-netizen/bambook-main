// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { Nav } from '../nav';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { fillEmailTemplate } from '../../../../server/src/shared/mistEmail';
import { formatProposalDisplay } from '../runtime/agentProposalDisplay';
import { reportSheet } from './modules/ReportSchedules';
import { FinanceDevBilling } from './FinanceDevBilling';
import { FinanceMultiAllocate } from './FinanceMultiAllocate';
import { DomesticInvoiceDialog } from './modules/DomesticInvoiceDialog';
import { LetterOfCreditLedger } from './modules/LetterOfCredits';
import { FrozenHistoryEvidence, QuotationHistoryEvidencePicker } from './modules/QuotationCostEvidence';
import { AgentProposalDialog, BatchProposalConfirmDialog } from './AgentProposalDialog';
import { quotationHistoryRows } from './modules/QuotationHistory';
import { platformOrderOptions } from './modules/platformShared';
import { SampleRequests } from './modules/SampleRequests';
import { TeamBoard } from './modules/TeamBoard';
import { ShipmentsPage } from './modules/ShipmentsPage';
import { DocumentCenterPage } from './modules/DocumentCenterPage';

const store = vi.hoisted(() => ({
  session: null as any,
  workspace: null as any,
  route: { view: 'shipments' } as any,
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

let host: HTMLDivElement;
let root: Root;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeSession(perms: string[], userId = 'u-ce1') {
  return {
    status: 'authenticated',
    sessionKey: 'sess-ce1',
    user: { id: userId, displayName: '合成测试员', companyId: 'co-syn' },
    hasPermission: (p: string) => perms.includes(p),
    canAccessView: () => true,
    hasRole: () => false,
  };
}

function makeBlankState(): MistState {
  let seq = 0;
  return createMistState({ id: () => `ce1-${++seq}`, now: '2026-06-01T00:00:00Z', actorId: 'u-ce1', actorName: '合成测试员' }, 'empty');
}

function renderInApp(node: React.ReactNode, routeOverride?: any) {
  act(() => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: routeOverride ?? store.route, go: vi.fn(), back: vi.fn(), stack: [] } as any}>
            {node}
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });
}

describe('Wave CE1: Shipments/Finance/LC/Docs/Quotes/Reports/Proposal/Email/SampleRequests & Cross-Module Masking & Locks', () => {
  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    store.route = { view: 'shipments' };
    store.session = makeSession(['shipments:read', 'customs:read', 'invoices:read']);
    store.workspace = {
      state: makeBlankState(),
      workspace: { id: 'ws-ce1', name: '合成公司', revision: 3, access: { role: 'member', canManageMembers: false, hidden: [] } },
      loading: false,
      saving: false,
      error: '',
      pending: null,
      pendingCreate: null,
      run: vi.fn().mockResolvedValue({ revision: 4, result: {} }),
      getLiveRevision: () => store.workspace.workspace?.revision,
      refresh: vi.fn().mockResolvedValue(undefined),
      recover: vi.fn().mockResolvedValue(undefined),
      uploadFile: vi.fn(),
      downloadFile: vi.fn(),
      fileUrl: vi.fn(),
    };
  });

  afterEach(() => {
    act(() => { root.unmount(); });
    host.remove();
    vi.clearAllMocks();
  });

  it('CE1-01: ShipmentsPage masks customer & consignee across list/preview/detail when !relations:read', () => {
    const state = makeBlankState();
    state.orders = [{ id: 'ord-1', code: 'SO-CE-1', type: 'fabric', customerId: 'c-1', customer: '秘密出运客户', currency: 'USD', amount: 1000, due: '2026-07-01', progress: 50, state: '生产中', tone: 'accent', owner: '测试', ownerId: 'u-ce1' } as any];
    state.fulfillment.shipments = [{
      id: 'shp-1',
      code: 'SHP-CE-1',
      domain: 'fabric',
      customerId: 'c-1',
      customer: '秘密出运客户',
      consignee: '秘密收货方 LLC',
      mode: 'sea',
      portOfLoading: 'Shanghai',
      portOfDischarge: 'Rotterdam',
      incoterm: 'FOB',
      plannedDate: '2026-06-20',
      booking: 'BK-1',
      requestedBy: '测试',
      requesterId: 'u-ce1',
      state: 'preparing',
      lines: [{ orderId: 'ord-1', lineId: 'l-1', quantity: 100 }],
      createdAt: '2026-06-01T00:00:00Z',
    } as any];
    store.workspace.state = state;
    store.session = makeSession(['shipments:read']);
    renderInApp(<ShipmentsPage />, { view: 'shipments', id: 'shp-1' });
    expect(document.body.textContent).toContain('SHP-CE-1');
    expect(document.body.textContent).not.toContain('秘密出运客户');
    expect(document.body.textContent).not.toContain('秘密收货方 LLC');
    expect(document.body.textContent).toContain('已隐藏');
  });

  it('CE1-02: FinanceDevBilling, FinanceMultiAllocate & DomesticInvoiceDialog mask customer names when !relations:read', () => {
    const state = makeBlankState();
    state.orders = [{
      id: 'ord-dom',
      code: 'SO-DOM-1',
      type: 'fabric',
      tradeScope: 'domestic',
      customerId: 'c-dom',
      customer: '保密内销客户',
      currency: 'CNY',
      amount: 1000,
      due: '2026-07-01',
      governance: { status: 'approved', contract: { kind: 'external', poNumber: 'P1' }, rounds: [] },
    } as any];
    state.orderLines = [{ id: 'l-dom', orderId: 'ord-dom', style: 'ST-1', name: '面料', qty: 10, price: 100, unit: '米' } as any];
    state.invoices = [
      { id: 'inv-dev', code: 'INV-DEV-1', devId: 'dev-1', orderId: '', order: 'DEV-1', customerId: 'c-dom', customer: '保密开发客户', amount: 500, open: 500, currency: 'CNY', due: '2026-07-01', state: 'open', financeStatus: 'pending' } as any,
      { id: 'inv-open', code: 'INV-OPEN-1', orderId: 'ord-dom', order: 'SO-DOM-1', customerId: 'c-dom', customer: '保密内销客户', amount: 1000, open: 1000, currency: 'CNY', due: '2026-07-01', state: 'open' } as any,
    ];
    const receipt: any = { id: 'rc-1', code: 'RC-1', date: '2026-06-01', payer: '保密付款方', amount: 1000, remaining: 1000, currency: 'CNY', state: 'open', ref: 'R1' };
    store.workspace.state = state;
    store.session = makeSession(['invoices:read', 'invoices:write', 'invoices:reconcile']);

    renderInApp(
      <>
        <FinanceDevBilling state={state} canInvoice busy={false} execute={vi.fn()} />
        <FinanceMultiAllocate receipt={receipt} invoices={[state.invoices[1]]} state={state} busy={false} onClose={vi.fn()} onSubmit={vi.fn()} />
        <DomesticInvoiceDialog open state={state} onClose={vi.fn()} onSubmit={vi.fn()} />
      </>,
    );
    expect(document.body.textContent).not.toContain('保密开发客户');
    expect(document.body.textContent).not.toContain('保密内销客户');
    expect(document.body.textContent).toContain('已隐藏');
  });

  it('CE1-03: LetterOfCreditLedger masks customer & partial LC when !relations:read and hides receipt payer when !suppliers:read', () => {
    const state = makeBlankState();
    state.orders = [{
      id: 'ord-lc',
      code: 'SO-LC-1',
      type: 'fabric',
      customerId: 'c-lc',
      customer: '保密信用证客户',
      currency: 'USD',
      amount: 5000,
      due: '2026-08-01',
      governance: { status: 'approved', contract: { kind: 'external', paymentMethod: 'LC', poNumber: 'LC-PO' }, rounds: [] },
    } as any];
    state.letterOfCredits = [{
      id: 'lc-1',
      code: 'LC-001',
      lcNo: 'LCNO-999',
      customerId: 'c-lc',
      customer: '保密信用证客户',
      orderIds: ['ord-lc'],
      issuingBank: 'Bank A',
      advisingBank: 'Bank B',
      confirmed: false,
      availableBy: 'sight',
      currency: 'USD',
      amount: 5000,
      tolerancePct: 0,
      issueDate: '2026-06-01',
      latestShipmentDate: '2026-07-15',
      expiryDate: '2026-08-15',
      expiryPlace: 'Shanghai',
      presentationDays: 21,
      partialShipment: false,
      transhipment: false,
      documentsRequired: 'CI/PL',
      note: '',
      presentations: [],
      amendments: [],
      fileIds: [],
      createdAt: '2026-06-01T00:00:00Z',
    } as any];
    state.partialLettersOfCredit = [{ id: 'plc-1', code: 'LC-002', lcNo: 'LCNO-PART', customer: '保密部分客户', orderIds: ['ord-lc'] } as any];
    store.workspace.state = state;
    store.session = makeSession(['customs:read', 'customs:write']);
    renderInApp(<LetterOfCreditLedger state={state} domain="fabric" needle="" can locked={false} loading={false} open={vi.fn()} run={store.workspace.run} />);
    expect(document.body.textContent).toContain('LCNO-999');
    expect(document.body.textContent).not.toContain('保密信用证客户');
    expect(document.body.textContent).not.toContain('保密部分客户');
    expect(document.body.textContent).toContain('已隐藏');
  });

  it('CE1-04: DocumentCenterPage masks shipment customer across list, header & detail when !relations:read', () => {
    const state = makeBlankState();
    state.fulfillment.shipments = [{
      id: 'shp-doc',
      code: 'SHP-DOC-1',
      domain: 'fabric',
      customerId: 'c-doc',
      customer: '保密单证客户',
      mode: 'sea',
      portOfLoading: 'Shanghai',
      portOfDischarge: 'Hamburg',
      state: 'preparing',
      lines: [],
    } as any];
    state.fulfillment.documents = [{
      id: 'doc-1',
      shipmentId: 'shp-doc',
      orderId: '',
      type: 'PL',
      version: 1,
      number: 'PL-2026-01',
      title: 'Packing List',
      status: 'draft',
      content: 'Details',
      actor: '单证',
      fileIds: [],
      createdAt: '2026-06-01T00:00:00Z',
    } as any];
    store.workspace.state = state;
    store.session = makeSession(['customs:read']);
    renderInApp(<DocumentCenterPage />, { view: 'document-center', id: 'doc-1', section: 'shp-doc' });
    expect(document.body.textContent).toContain('PL-2026-01');
    expect(document.body.textContent).not.toContain('保密单证客户');
    expect(document.body.textContent).toContain('已隐藏');
  });

  it('CE1-05: QuotationCostEvidence masks customerNameAtCapture & history picker customer names when !relations:read', () => {
    const state = makeBlankState();
    state.customers = [{ id: 'c-q', name: '保密历史客户', code: 'C-Q' } as any];
    const quote: any = {
      id: 'q-1',
      code: 'QT-1',
      customerId: 'c-q',
      currency: 'USD',
      status: 'Draft',
      validUntil: '2026-12-31',
      deliveryTerms: 'FOB',
      paymentTerms: 'T/T',
      lines: [{ id: 'ql-1', productId: 'p-1', name: 'Wool', style: 'W-1', qty: '100', unit: '米', price: '10', amount: '1000', specification: '' }],
    };
    const oldQuote: any = { ...quote, id: 'q-0', code: 'QT-0', status: 'Sent', lines: [{ ...quote.lines[0], id: 'ql-0' }] };
    state.market.quotations = [oldQuote, quote];
    store.workspace.state = state;
    store.session = makeSession(['quotations:read']);
    const evidence: any = {
      version: 'v1',
      reason: '参考旧价',
      source: {
        quotationId: 'q-0',
        lineId: 'ql-0',
        quoteCode: 'QT-0',
        revision: 1,
        customerNameAtCapture: '保密冻结客户',
        status: 'Sent',
        currency: 'USD',
        deliveryTerms: 'FOB',
        paymentTerms: 'T/T',
        season: 'AW26',
        validUntil: '2026-12-31',
        deliveryEvidence: '',
        responseEvidence: '',
        line: oldQuote.lines[0],
        feedback: [],
      },
    };
    renderInApp(
      <>
        <FrozenHistoryEvidence evidence={evidence} />
        <QuotationHistoryEvidencePicker state={state} quote={quote} line={quote.lines[0]} value={undefined} onChange={vi.fn()} disabled={false} />
      </>,
    );
    expect(document.body.textContent).not.toContain('保密冻结客户');
    expect(document.body.textContent).not.toContain('保密历史客户');
    expect(document.body.textContent).toContain('已隐藏');
  });

  it('CE1-06: reportSheet masks customer names across sales/aging/orders/margin when canReadCustomers is false', () => {
    const state = makeBlankState();
    state.orders = [{ id: 'o-r', code: 'SO-R-1', type: 'fabric', customerId: 'c-r', customer: '保密报表客户', currency: 'USD', amount: 1200, due: '2026-07-01', createdAt: '2026-05-15T00:00:00Z', progress: 40, state: '生产中', tone: 'accent', governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-R-1' }, rounds: [] } } as any];
    state.invoices = [{ id: 'i-r', code: 'INV-R-1', orderId: 'o-r', order: 'SO-R-1', customerId: 'c-r', customer: '保密报表客户', currency: 'USD', amount: 1200, open: 1200, due: '2026-05-01', issuedAt: '2026-05-16T00:00:00Z', state: '未收' } as any];
    for (const kind of ['sales', 'aging', 'orders', 'margin'] as const) {
      const hidden = reportSheet(state, kind, '2026-06-01', undefined, true, false);
      expect(JSON.stringify(hidden.rows)).not.toContain('保密报表客户');
      expect(JSON.stringify(hidden.rows)).toContain('已隐藏');
      const visible = reportSheet(state, kind, '2026-06-01', undefined, true, true);
      expect(JSON.stringify(visible.rows)).toContain('保密报表客户');
    }
  });

  it('CE1-07: formatProposalDisplay & BatchProposalConfirmDialog mask customer/supplier/consignee/procurement price', () => {
    const state = makeBlankState();
    state.customers = [{ id: 'c-p', name: '秘密提议客户' } as any];
    state.market.suppliers = [{ id: 's-p', name: '秘密提议供应商' } as any];
    const proposals: any[] = [
      { id: 'pr-1', state: 'pending', owner: '测试员', createdAt: '2026-06-01T00:00:00Z', summary: ['创建订单草稿 秘密提议客户', '客户：秘密提议客户 · USD 9,999'], command: { type: 'order.create', payload: { customerId: 'c-p', currency: 'USD', lines: [{ qty: 10, price: 20 }] } } },
      { id: 'pr-2', state: 'pending', owner: '测试员', createdAt: '2026-06-01T00:00:00Z', summary: ['保存采购草稿 秘密提议供应商 9999 CNY', '供应商：秘密提议供应商 · 单价 99.99'], command: { type: 'fulfillment.procurement.save', payload: { supplierId: 's-p', description: '坯布', quantity: 100, unit: '米', price: 99.99, currency: 'CNY' } } },
      { id: 'pr-3', state: 'pending', owner: '测试员', createdAt: '2026-06-01T00:00:00Z', summary: ['保存出运计划 秘密收货方', '收货方：秘密收货方 · LA'], command: { type: 'fulfillment.shippingPlans.save', payload: { consignee: '秘密收货方', portOfDischarge: 'LA', mode: 'sea', lines: [{}] } } },
      { id: 'pr-4', state: 'pending', owner: '测试员', createdAt: '2026-06-01T00:00:00Z', summary: ['保存供应商档案 秘密提议供应商', '供应商：秘密提议供应商'], command: { type: 'market.supplier.save', payload: { input: { name: '秘密提议供应商', type: '面料厂', country: 'CN' } } } },
      { id: 'pr-5', state: 'pending', owner: '测试员', createdAt: '2026-06-01T00:00:00Z', summary: ['办理采购询价 秘密提议供应商 9999 CNY'], command: { type: 'rfq.quote', payload: { supplierId: 's-p', price: 9999 } } },
    ];
    // Even when backend strips state.customers/state.market.suppliers, formatProposalDisplay must still suppress raw summary lines!
    const strippedState = makeBlankState();
    for (const p of proposals) {
      const out = formatProposalDisplay(p, strippedState, { canReadCustomers: false, canReadSuppliers: false, canReadProcurementPrice: false });
      const blob = JSON.stringify(out);
      expect(blob).not.toContain('秘密提议客户');
      expect(blob).not.toContain('秘密提议供应商');
      expect(blob).not.toContain('秘密收货方');
      expect(blob).not.toContain('9,999');
      expect(blob).not.toContain('9999');
      expect(out.summaryLines).toEqual([]);
    }
    store.workspace.state = state;
    store.session = makeSession(['orders:read', 'sensitive:cost', 'procurement:approve']);
    renderInApp(
      <>
        <AgentProposalDialog proposal={proposals[2]} state={state} onClose={vi.fn()} run={store.workspace.run} onDone={vi.fn()} />
        <BatchProposalConfirmDialog open proposals={proposals.slice(0, 4)} state={state} onClose={vi.fn()} run={store.workspace.run} onDone={vi.fn()} />
      </>,
    );
    expect(document.body.textContent).not.toContain('秘密提议客户');
    expect(document.body.textContent).not.toContain('秘密提议供应商');
    expect(document.body.textContent).not.toContain('秘密收货方');
    expect(document.body.textContent).not.toContain('9999');

    // Red-team polish checks: quotationHistoryRows search oracle & platformOrderOptions masking
    const histState = makeBlankState();
    histState.customers = [{ id: 'c-h', name: '机密历史检索客户' } as any];
    const baseLine = { id: 'l-1', name: '纯棉平纹', style: 'S1', specification: '', qty: 100, unit: '米', price: 10, currency: 'USD' } as any;
    const curQuote = { id: 'q-cur', code: 'QT-CUR', customerId: 'c-h', status: 'Draft', createdAt: '2026-06-01T00:00:00Z', deliveryTerms: 'FOB', paymentTerms: 'T/T', lines: [baseLine] } as any;
    const oldQuote = { id: 'q-old', code: 'QT-OLD', customerId: 'c-h', status: 'Sent', createdAt: '2026-05-01T00:00:00Z', deliveryTerms: 'FOB', paymentTerms: 'T/T', lines: [{ ...baseLine, id: 'l-2' }] } as any;
    histState.market.quotations = [curQuote, oldQuote];
    expect(quotationHistoryRows(histState, curQuote, baseLine, { query: '机密历史检索客户', source: 'all', customer: 'all', base: 'all' }, false)).toHaveLength(0);
    expect(quotationHistoryRows(histState, curQuote, baseLine, { query: '机密历史检索客户', source: 'all', customer: 'all', base: 'all' }, true)).toHaveLength(1);
    histState.orders = [{ id: 'o-opt', code: 'SO-OPT-1', customer: '机密下拉客户' } as any];
    expect(platformOrderOptions(histState, false)).toEqual([{ value: 'o-opt', label: 'SO-OPT-1' }]);
  });

  it('CE1-08: fillEmailTemplate keeps {客户} unexpanded when canReadCustomers is false while expanding {订单号}', () => {
    const state = makeBlankState();
    state.customers = [{ id: 'c-em', name: '机密邮件客户' } as any];
    state.orders = [{ id: 'o-em', code: 'SO-EM-9', customerId: 'c-em', customer: '机密邮件客户', due: '2026-08-01' } as any];
    const masked = fillEmailTemplate(state, 'Dear {客户}, order {订单号}', [{ kind: 'order', id: 'o-em' }], { canReadCustomers: false });
    expect(masked).toBe('Dear {客户}, order SO-EM-9');
    expect(masked).not.toContain('机密邮件客户');
    const unmasked = fillEmailTemplate(state, 'Dear {客户}, order {订单号}', [{ kind: 'order', id: 'o-em' }], { canReadCustomers: true });
    expect(unmasked).toBe('Dear 机密邮件客户, order SO-EM-9');
  });

  it('CE1-09: SampleRequestsTab hides customer, recipient & address when !relations:read and hides edit actions for out-of-scope requests', () => {
    const state = makeBlankState();
    state.sampleRequests = [{
      id: 'sr-foreign',
      code: 'SR-CE-1',
      customerId: 'c-foreign',
      customer: '保密索样客户',
      description: '羊毛色卡',
      quantity: 2,
      unit: '份',
      recipient: '保密收件人',
      address: '保密寄送地址 99 号',
      neededBy: '2026-07-10',
      state: 'open',
      requesterId: 'u-other',
      requester: '同事',
      shipments: [],
      createdAt: '2026-06-01T00:00:00Z',
    } as any];
    store.workspace.state = state;
    store.workspace.workspace.access = { role: 'member', canManageMembers: false, hidden: [], manageableCustomerIds: ['c-own'] };
    store.session = makeSession(['products:read', 'products:write', 'sample:room:write'], 'u-ce1');
    renderInApp(<SampleRequests />, { view: 'samples', id: 'sr-foreign', section: 'requests' });
    expect(document.body.textContent).toContain('SR-CE-1');
    expect(document.body.textContent).not.toContain('保密索样客户');
    expect(document.body.textContent).not.toContain('保密收件人');
    expect(document.body.textContent).not.toContain('保密寄送地址 99 号');
    expect(document.body.textContent).not.toContain('据单寄出');
  });

  it('CE1-10: TeamBoard hides order/invoice customer names and dormant customers section when !relations:read', () => {
    const state = makeBlankState();
    state.customers = [{ id: 'c-tb', code: 'C-TB', name: '秘密看板客户', ownerId: 'u-m1', owner: '成员甲' } as any];
    state.orders = [{ id: 'o-tb', code: 'SO-TB-1', type: 'fabric', customerId: 'c-tb', customer: '秘密看板客户', ownerId: 'u-m1', owner: '成员甲', currency: 'USD', amount: 1000, due: '2026-05-01', progress: 30, state: '生产中', tone: 'warn', governance: { status: 'approved', contract: { kind: 'external', poNumber: 'P1' }, rounds: [] } } as any];
    state.invoices = [{ id: 'i-tb', code: 'INV-TB-1', orderId: 'o-tb', order: 'SO-TB-1', customerId: 'c-tb', customer: '秘密看板客户', currency: 'USD', amount: 1000, open: 1000, due: '2026-05-01', state: 'open' } as any];
    store.workspace.state = state;
    store.session = makeSession(['orders:read', 'invoices:read', 'relations:admin'], 'u-ce1');
    renderInApp(
      <TeamBoard
        state={state}
        members={[{ id: 'u-m1', name: '成员甲', role: 'sales' }]}
        viewer={{ id: 'u-ce1', owner: true }}
        can
        busy={false}
        run={store.workspace.run}
        go={vi.fn()}
      />,
    );
    const memberCell = Array.from(host.querySelectorAll('b')).find(el => el.textContent?.includes('成员甲')) as HTMLElement | undefined;
    expect(memberCell).toBeDefined();
    act(() => { memberCell!.click(); });
    expect(document.body.textContent).toContain('SO-TB-1');
    expect(document.body.textContent).not.toContain('秘密看板客户');
    expect(document.body.textContent).not.toContain('久未跟进客户');
  });
});
