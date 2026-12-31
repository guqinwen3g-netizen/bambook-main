// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot } from '../../../../components/mist';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav } from '../nav';
import { visibleEntityEvents } from '../runtime/eventVisibility';
import { moduleSearchRecords, workspaceSearchRecords } from '../runtime/search';

const mocks = vi.hoisted(() => ({
  ws: null as any,
  perms: new Set<string>(['relations:read', 'suppliers:read', 'orders:read', 'invoices:read', 'vouchers:read', 'customs:read', 'customs:write', 'products:read', 'products:write', 'quotations:read', 'quotations:write', 'pricing:read', 'sensitive:cost', 'sensitive:profit', 'procurement:read', 'procurement:write', 'qc:read', 'inventory:read', 'inventory:write', 'aftersales:read', 'sample:room:write']),
  canAccessView: null as null | ((v: string) => boolean),
  csv: vi.fn(),
  go: vi.fn(),
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => mocks.ws,
  useOptionalMistWorkspace: () => mocks.ws,
}));

vi.mock('../runtime/auth', () => {
  const useMistSession = () => ({
    status: 'authenticated',
    sessionKey: 'ck1-sess',
    user: { id: 'u-ck1', name: 'CK Tester', companyId: 'co-ck1' },
    hasPermission: (p: string) => mocks.perms.has(p),
    canAccessView: (v: string) => (mocks.canAccessView ? mocks.canAccessView(v) : true),
  });
  return {
    useMistSession,
    useOptionalMistSession: useMistSession,
    requestMistAuthRecheck: vi.fn(),
  };
});

vi.mock('./modules/ModuleWorkbench', async importOriginal => ({
  ...(await importOriginal<typeof import('./modules/ModuleWorkbench')>()),
  downloadModuleCsv: mocks.csv,
}));

import { OrderHistory } from './OrderHistory';
import { Events } from './modules/fulfillmentKit';
import { MarketHistory } from './modules/marketShared';
import { DevDetailPage } from './DevDetailPage';
import { DocumentCenterPage } from './modules/DocumentCenterPage';
import { QuotationFeedbackPage } from './modules/QuotationFeedbackPage';
import { QuotationCostingPage } from './modules/QuotationCostingPage';
import { FrozenHistoryEvidence, QuotationHistoryEvidencePicker } from './modules/QuotationCostEvidence';
import { QcDispositionPanel } from './modules/QcDispositionPanel';
import { InvoicePage } from './modules/InvoicePage';
import { ClaimRepairWork, repairRecordSpec, repairDispatchSpec } from './modules/ClaimRepairWork';
import { SampleRequests } from './modules/SampleRequests';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeState(): MistState {
  const s = createMistState({ id: () => '', now: '2026-12-31T08:00:00Z', actorName: '系统' }, 'empty');
  s.customers = [
    { id: 'c-secret', code: 'C-01', name: 'SecretMaison', country: 'FR', city: 'Paris', owner: 'Mia', ownerId: 'u-ck1' } as any,
  ];
  s.market.suppliers = [
    { id: 'sup-secret', code: 'S-01', name: 'HiddenMillFab', type: 'fabric', country: 'CN', status: 'active' } as any,
  ];
  s.market.relations = [
    { id: 'rel-cust', name: 'SecretMaison', category: 'Customer', customerId: 'c-secret', status: 'active', aliases: ['SecretMaison'] } as any,
    { id: 'rel-sup', name: 'HiddenMillFab', category: 'Supplier', supplierId: 'sup-secret', status: 'active', aliases: ['HiddenMillFab'] } as any,
    { id: 'rel-dual', name: 'DualPartner', category: 'Customer', customerId: 'c-secret', supplierId: 'sup-secret', status: 'active', aliases: [] } as any,
  ];
  return s;
}

describe('Wave CK1 — Frontend Counterparty Masking, Entity Timelines, Search & Live Revocation', () => {
  let host: HTMLElement;
  let root: Root;

  beforeEach(() => {
    mocks.perms = new Set(['relations:read', 'suppliers:read', 'orders:read', 'invoices:read', 'vouchers:read', 'customs:read', 'customs:write', 'products:read', 'products:write', 'quotations:read', 'quotations:write', 'pricing:read', 'sensitive:cost', 'sensitive:profit', 'procurement:read', 'procurement:write', 'qc:read', 'inventory:read', 'inventory:write', 'aftersales:read', 'sample:room:write']);
    mocks.canAccessView = null;
    mocks.csv.mockReset();
    mocks.go.mockReset();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  const renderWithNav = (node: React.ReactNode, route: any = { view: 'orders/detail' }) => {
    act(() => {
      root.render(
        <MistRoot>
          <Nav.Provider value={{ route, go: mocks.go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
            {node}
          </Nav.Provider>
        </MistRoot>,
      );
    });
  };

  it('CK1-01: visibleEntityEvents, OrderHistory, Events and MarketHistory mask hidden counterparties and enforce entity scoping', () => {
    const state = makeState();
    state.events = [
      { id: 'ev-1', entityType: 'order', entityId: 'ord-1', actor: 'Mia', at: '2026-12-31T08:00:00Z', text: '客户 SecretMaison 确认由 HiddenMillFab 生产' },
      { id: 'ev-2', entityType: 'shipment', entityId: 'shp-1', actor: 'Ops', at: '2026-12-31T08:00:00Z', text: '发给 SecretMaison 的出运由 HiddenMillFab 发出' },
      { id: 'ev-3', entityType: 'customer', entityId: 'c-secret', actor: 'Sales', at: '2026-12-31T08:00:00Z', text: '客户专属跟进记录' },
      { id: 'ev-4', entityType: 'supplier', entityId: 'sup-secret', actor: 'Buyer', at: '2026-12-31T08:00:00Z', text: '供应商专属审核记录' },
    ];
    const masked = visibleEntityEvents(state, e => e.entityType === 'order', { canReadCustomers: false, canReadSuppliers: false });
    expect(masked[0].text).not.toContain('SecretMaison');
    expect(masked[0].text).not.toContain('HiddenMillFab');
    expect(masked[0].text).toContain('已隐藏');

    mocks.perms.delete('relations:read');
    mocks.perms.delete('suppliers:read');
    mocks.ws = { state, workspace: { id: 'ws-1', revision: 1 }, loading: false, saving: false, error: '', run: vi.fn(), refresh: vi.fn() };
    renderWithNav(
      <>
        <OrderHistory state={state} orderId="ord-1" go={mocks.go} />
        <Events entity="shipment" id="shp-1" />
        <MarketHistory id="rel-dual" domain="market.relation" bare />
      </>,
    );
    expect(host.textContent).not.toContain('SecretMaison');
    expect(host.textContent).not.toContain('HiddenMillFab');
    expect(host.textContent).not.toContain('客户专属跟进记录');
    expect(host.textContent).not.toContain('供应商专属审核记录');
  });

  it('CK1-02: workspaceSearchRecords & moduleSearchRecords respect hiddenSections and mask free-text counterparties', () => {
    const state = makeState();
    state.orders = [{ id: 'ord-1', code: 'SO-1', customerId: 'c-secret', customer: 'SecretMaison', season: 'AW26', owner: 'Mia' } as any];
    state.orderLines = [{ id: 'ol-1', orderId: 'ord-1', style: 'ST-1', name: 'SecretMaison 定制裙', nameEn: 'HiddenMillFab Dress' } as any];
    state.platform.claims = [{ id: 'clm-1', code: 'CLM-1', title: 'SecretMaison 针对 HiddenMillFab 索赔', state: 'Processing' } as any];
    state.fulfillment.documents = [{ id: 'doc-1', number: 'CI-1', title: 'SecretMaison 商业发票', shipmentId: 's1', type: 'CI', status: 'draft', version: 1, fileIds: [] } as any];
    state.fulfillment.samples = [{ id: 'smp-1', code: 'SMP-1', name: 'HiddenMillFab 样布', unit: '米', available: 5 } as any];

    const records = workspaceSearchRecords(state, () => true, {
      canReadCustomers: false,
      canReadSuppliers: false,
      hiddenSections: new Set(['orders', 'claims']),
    });
    expect(records.some(r => r.group === '订单')).toBe(false);
    expect(records.some(r => r.group === '索赔')).toBe(false);
    const serialized = JSON.stringify(records);
    expect(serialized).not.toContain('SecretMaison');
    expect(serialized).not.toContain('HiddenMillFab');

    const modRecs = moduleSearchRecords(state, () => true, {
      canReadCustomers: false,
      canReadSuppliers: false,
      hiddenSections: new Set(['customs']),
    });
    expect(modRecs.some(r => r.view === 'document-center')).toBe(false);
  });

  it('CK1-03: DevDetailPage redacts customer confirmations when !relations:read and hides factory picker when !suppliers:read', () => {
    const state = makeState();
    state.devs = [{
      id: 'dev-1', code: 'DEV-01', style: 'ST-9', name: '风衣开发', customerId: 'c-secret', customer: 'SecretMaison',
      owner: 'Mia', ownerId: 'u-ck1', due: '2026-12-31', state: '打样中', tone: 'neutral', fileIds: [],
      versionIds: ['ver-1'], currentVersionId: 'ver-1', goal: '目标', fabric: '棉',
      values: { initiator: 'customer', factories: ['sup-secret'], sampleForm: '件', sampleUnit: '件', sizeBase: 'M' },
    } as any];
    state.versions = [{
      id: 'ver-1', devId: 'dev-1', label: 'R1-A', factoryId: 'sup-secret', factory: 'HiddenMillFab',
      sample: 'SMP-1', sampleQuantity: 1, fileIds: [],
      qc: { result: 'pass', reviewer: 'QC', reviewedAt: '2026-12-30T08:00:00Z', report: 'RPT-1', opinion: 'ok', measurements: [] },
      confirmations: [{
        id: 'cf-1', result: 'approved', confirmer: 'Claire SecretBuyer', organization: 'SecretMaison HQ',
        confirmedAt: '2026-12-30T09:00:00Z', basis: 'SecretMaison 邮件确认', originalText: 'SecretMaison 认可大货',
      }],
    } as any];
    state.events = [{ id: 'ev-d1', entityType: 'development', entityId: 'dev-1', actor: 'Mia', at: '2026-12-31T08:00:00Z', text: '客户 SecretMaison 发给 HiddenMillFab 打样' }];
    mocks.perms.delete('relations:read');
    mocks.perms.delete('suppliers:read');
    mocks.ws = { state, workspace: { id: 'ws-1', revision: 1 }, loading: false, saving: false, error: '', run: vi.fn(), refresh: vi.fn(), uploadFile: vi.fn(), downloadFile: vi.fn() };
    renderWithNav(<DevDetailPage />, { view: 'development/detail', id: 'dev-1' });
    expect(host.textContent).not.toContain('Claire SecretBuyer');
    expect(host.textContent).not.toContain('SecretMaison');
    expect(host.textContent).not.toContain('HiddenMillFab');
  });

  it('CK1-04: DocumentCenterPage gates CI receivables block on invoices:read + hiddenSections and masks doc title/content/evidence', () => {
    const state = makeState();
    state.orders = [{ id: 'ord-1', code: 'SO-1', customerId: 'c-secret', customer: 'SecretMaison', currency: 'USD', type: 'garment' } as any];
    state.fulfillment.shipments = [{ id: 'shp-1', code: 'SHP-1', domain: 'garment', customer: 'SecretMaison', mode: 'sea', portOfLoading: 'SH', portOfDischarge: 'LEH', state: 'preparing', lines: [{ orderId: 'ord-1', lineId: 'l1', quantity: 10 }] } as any];
    state.invoices = [{ id: 'inv-1', code: 'INV-1', orderId: 'ord-1', order: 'SO-1', customer: 'SecretMaison', currency: 'USD', amount: 8888, open: 8888, due: '2027-01-15' } as any];
    state.fulfillment.documents = [{
      id: 'doc-1', shipmentId: 'shp-1', orderId: 'ord-1', invoiceId: 'inv-1', type: 'CI', number: 'CI-100',
      title: 'SecretMaison 商业发票', content: '发往 SecretMaison 由 HiddenMillFab 供货', version: 1, status: 'issued',
      actor: 'Ops', createdAt: '2026-12-31T08:00:00Z', issuedAt: '2026-12-31T08:00:00Z', fileIds: [],
      externalIssue: { issuer: 'SecretMaison 代理', at: '2026-12-31T08:00:00Z', evidence: 'SecretMaison 原件签收单' },
    } as any];
    mocks.perms.delete('invoices:read');
    mocks.perms.delete('relations:read');
    mocks.perms.delete('suppliers:read');
    mocks.ws = { state, workspace: { id: 'ws-1', revision: 1, access: { hidden: [{ key: 'receivables' }] } }, loading: false, saving: false, error: '', run: vi.fn(), refresh: vi.fn(), downloadFile: vi.fn() };
    renderWithNav(<DocumentCenterPage />, { view: 'document-center', id: 'doc-1' });
    expect(host.textContent).not.toContain('8,888');
    expect(host.textContent).not.toContain('财务应收');
    expect(host.textContent).not.toContain('SecretMaison');
    expect(host.textContent).not.toContain('HiddenMillFab');
  });

  it('CK1-05: QuotationFeedbackPage masks contact & free-text counterparties and hides correction button without relations:read', () => {
    const state = makeState();
    state.market.quotations = [{
      id: 'q-1', code: 'QT-1', customerId: 'c-secret', currency: 'USD', status: 'Sent', revision: 1,
      lines: [{ id: 'ql-1', style: 'ST-1', name: 'SecretMaison 款', specification: 'HiddenMillFab 规格', qty: '100', unit: '件', price: '12' }],
      feedback: [{
        id: 'fb-1', actor: 'Mia', createdAt: '2026-12-31T08:00:00Z', files: [],
        target: { code: 'QT-1', revision: 1, customerName: 'SecretMaison', currency: 'USD', deliveryTerms: 'FOB SecretMaison', paymentTerms: 'TT', validUntil: '2027-01-31', lines: [{ id: 'ql-1', style: 'ST-1', name: 'SecretMaison 款', specification: 'HiddenMillFab 规格', qty: '100', unit: '件', price: '12' }] },
        input: { kind: 'counteroffer', receivedOn: '2026-12-31', channel: '邮件', contact: 'Alice SecretContact', evidence: 'SecretMaison 邮件要求降价', reasonOrigin: 'customer', reasons: ['price'], reasonDetail: '对标 HiddenMillFab 报价', nextAction: '回复 SecretMaison', followUpOn: '2027-01-05', requestedTerms: 'SecretMaison 账期 60天', lines: [{ lineId: 'ql-1', price: '11', quantity: '100', conditions: 'SecretMaison 验货' }], fileIds: [], correctionOfId: '', correctionReason: '' },
      }],
    } as any];
    mocks.perms.delete('relations:read');
    mocks.perms.delete('suppliers:read');
    mocks.ws = { state, workspace: { id: 'ws-1', revision: 1 }, loading: false, saving: false, error: '', run: vi.fn(), refresh: vi.fn() };
    renderWithNav(<QuotationFeedbackPage />, { view: 'quotations', id: 'q-1', section: 'feedback' });
    expect(host.textContent).not.toContain('Alice SecretContact');
    expect(host.textContent).not.toContain('SecretMaison');
    expect(host.textContent).not.toContain('HiddenMillFab');
    expect(host.textContent).not.toContain('追加更正');
  });

  it('CK1-06: FrozenHistoryEvidence gates navigation buttons on View.Quotations and masks free-text counterparties in costing/evidence', () => {
    const state = makeState();
    mocks.perms.delete('relations:read');
    mocks.perms.delete('suppliers:read');
    mocks.canAccessView = view => view !== 'quotations';
    mocks.ws = { state, workspace: { id: 'ws-1', revision: 1 }, loading: false, saving: false, error: '', run: vi.fn(), refresh: vi.fn() };
    renderWithNav(
      <FrozenHistoryEvidence
        state={state}
        evidence={{
          version: '1',
          reason: '参考 SecretMaison 与 HiddenMillFab 历史单',
          source: {
            quotationId: 'q-old', lineId: 'ql-old', quoteCode: 'QT-OLD', revision: 1, status: 'Sent',
            customerNameAtCapture: 'SecretMaison', currency: 'USD', deliveryTerms: 'FOB SecretMaison',
            paymentTerms: 'TT', season: 'SS26', validUntil: '2026-12-31',
            deliveryEvidence: 'SecretMaison 签收', responseEvidence: 'HiddenMillFab 报价单',
            line: { style: 'ST-1', price: '10', qty: '100', unit: '件', specification: 'HiddenMillFab 棉', sourceVersionId: '' },
            costing: { id: 'c1', modelVersion: '1', cost: '6', basis: 'HiddenMillFab 报单 6 USD' },
            feedback: [],
          } as any,
        }}
      />,
    );
    expect(host.textContent).not.toContain('SecretMaison');
    expect(host.textContent).not.toContain('HiddenMillFab');
    expect(host.textContent).not.toContain('查看历史原报价');
    expect(host.textContent).not.toContain('查看原反馈历史');
    expect(QuotationHistoryEvidencePicker).toBeTypeOf('function');
    expect(QuotationCostingPage).toBeTypeOf('function');
  });

  it('CK1-07: QcDispositionPanel masks concession customer fields, live chargeback amount without procurement:write, and note', () => {
    const state = makeState();
    state.fulfillment.qcReports = [{ id: 'rpt-1', result: 'reject' } as any];
    const task: any = {
      id: 'qc-1', kind: 'production', state: 'blocked', factory: 'HiddenMillFab', reportIds: ['rpt-1'],
      source: { kind: 'orderLine', orderId: 'ord-1', lineId: 'ol-1', productionId: 'pr-1' },
      dispositions: [
        { id: 'd1', kind: 'concession', status: 'approved', requester: 'Mia', at: '2026-12-31T08:00:00Z', scope: 'SecretMaison 全部 500 件', customerEvidence: 'SecretMaison 邮件同意', note: 'SecretMaison 让步由 HiddenMillFab 承担', fileIds: [] },
        { id: 'd2', kind: 'chargeback', status: 'open', requester: 'Mia', at: '2026-12-31T08:00:00Z', purchaseId: 'po-1', purchaseCode: 'PO-1', amount: 1234, currency: 'CNY', note: '扣 HiddenMillFab 质检费', fileIds: [] },
      ],
    };
    mocks.perms.delete('relations:read');
    mocks.perms.delete('suppliers:read');
    mocks.perms.delete('procurement:write');
    mocks.ws = { state, workspace: { id: 'ws-1', revision: 1 }, loading: false, saving: false, error: '', run: vi.fn(), refresh: vi.fn(), uploadFile: vi.fn(), downloadFile: vi.fn() };
    renderWithNav(<QcDispositionPanel task={task} state={state} canDispose={false} locked={false} />);
    expect(host.textContent).not.toContain('SecretMaison');
    expect(host.textContent).not.toContain('HiddenMillFab');
    expect(host.textContent).not.toContain('1234');
  });

  it('CK1-08: InvoicePage hides payables stat/tab when vouchers:read missing or payables hidden, and masks detail texts & cross-entity events', () => {
    const state = makeState();
    state.orders = [{ id: 'ord-1', code: 'SO-1', customerId: 'c-secret', customer: 'SecretMaison', currency: 'USD' } as any];
    state.invoices = [{
      id: 'inv-1', code: 'CI-1', orderId: 'ord-1', order: 'SO-1', customerId: 'c-secret', customer: 'SecretMaison',
      due: '2027-01-01', amount: 500, open: 500, currency: 'USD',
      bankCharges: [{ id: 'bc-1', receiptId: 'r-1', amount: 10, currency: 'USD', at: '2026-12-31T08:00:00Z', actor: 'Fin', reason: 'SecretMaison 银行中转费' }],
    } as any];
    state.fulfillment.documents = [{ id: 'doc-1', shipmentId: 'shp-1', orderId: 'ord-1', invoiceId: 'inv-1', type: 'CI', number: 'CI-1', status: 'issued', content: 'SecretMaison 发票正文', fileIds: [] } as any];
    state.events = [
      { id: 'ev-i1', entityType: 'invoice', entityId: 'inv-1', actor: 'Fin', at: '2026-12-31T08:00:00Z', text: 'SecretMaison 发票确认' },
      { id: 'ev-wrong', entityType: 'order', entityId: 'inv-1', actor: 'Other', at: '2026-12-31T08:00:00Z', text: '串话事件不应显示' },
    ];
    mocks.perms.delete('vouchers:read');
    mocks.perms.delete('relations:read');
    mocks.ws = { state, workspace: { id: 'ws-1', revision: 1, access: { hidden: [{ key: 'payables' }] } }, loading: false, saving: false, error: '', run: vi.fn(), refresh: vi.fn(), downloadFile: vi.fn() };
    renderWithNav(<InvoicePage />, { view: 'invoices' });
    expect(host.textContent).not.toContain('供应商应付');

    renderWithNav(<InvoicePage />, { view: 'invoices', id: 'inv-1' });
    expect(host.textContent).not.toContain('SecretMaison');
    expect(host.textContent).not.toContain('串话事件不应显示');
  });

  it('CK1-09: ClaimRepairWork masks supplier warehouseName/external place/technician and specs check live suppliers:read', async () => {
    const state = makeState();
    state.fulfillment.warehouses = [
      { id: 'wh-own', code: 'W1', name: '自有仓', custodian: 'company', active: true } as any,
      { id: 'wh-sup', code: 'W2', name: 'HiddenMillFab 工厂仓', supplierId: 'sup-secret', custodian: 'supplier', active: true } as any,
    ];
    const goods: any = {
      id: 'g-1', claimId: 'clm-1',
      repairDispatches: [{
        id: 'disp-1', receivedEventId: 'rec-1', batchNumber: 'B1', quantity: 10, unit: '件',
        supplierId: 'sup-secret', supplierName: 'HiddenMillFab', originWarehouseName: '自有仓', originLocation: 'A1',
        warehouseName: 'HiddenMillFab 工厂仓', location: 'B2', address: '保密地址', date: '2026-12-30',
        recipient: '厂长张三', reference: 'REF-1', basis: '送 HiddenMillFab 维修', actor: 'Ops', fileIds: [],
      }],
      repairs: [{
        id: 'rep-1', receivedEventId: 'rec-1', externalDispatchId: 'disp-1', warehouseId: 'wh-sup', batchNumber: 'B1', quantity: 10, unit: '件', domain: 'garment',
        supplierId: 'sup-secret', supplierName: 'HiddenMillFab', technician: '外修师傅老王',
        place: 'HiddenMillFab 工厂仓 · B2', completedAt: '2026-12-31', basis: 'HiddenMillFab 返修完成', actor: 'Ops', fileIds: [],
      }],
    };
    mocks.perms.delete('suppliers:read');
    mocks.ws = { state, workspace: { id: 'ws-1', revision: 1 } };
    renderWithNav(<ClaimRepairWork goods={goods} state={state} busy={false} />);
    expect(host.textContent).not.toContain('HiddenMillFab');
    expect(host.textContent).not.toContain('外修师傅老王');

    let liveSup = true;
    const rec: any = { id: 'rec-1', batchNumber: 'B1', quantity: 10, unit: '件', warehouseId: 'wh-own', location: 'A1' };
    const dispatchSpec = repairDispatchSpec(state, goods, rec, vi.fn(), 1, true, () => liveSup);
    liveSup = false;
    expect(() => dispatchSpec.submit({ warehouseId: 'wh-sup', location: 'B2', date: '2026-12-31', recipient: 'x', reference: 'y', basis: 'z', fileId: '' })).toThrow('需要供应商档案查看权限');
    expect(repairRecordSpec).toBeTypeOf('function');
  });

  it('CK1-10: SampleRequests masks free-text counterparties and exempts hidden orders section from false fulfill blocker', () => {
    const state = makeState();
    state.orders = []; // orders section hidden & pruned
    state.sampleRequests = [{
      id: 'sr-1', code: 'SR-01', customerId: 'c-secret', customer: 'SecretMaison', orderId: 'ord-pruned',
      description: '寄给 SecretMaison 的 HiddenMillFab 样衣', quantity: 2, unit: '件',
      recipient: 'Bob', address: 'Paris 1', neededBy: '2027-01-10', note: 'SecretMaison 加急备注',
      requester: 'Mia', requesterId: 'u-ck1', createdAt: '2026-12-31T08:00:00Z', state: 'open', shipments: [],
    } as any];
    mocks.perms.delete('relations:read');
    mocks.perms.delete('suppliers:read');
    mocks.ws = { state, workspace: { id: 'ws-1', revision: 1, access: { hidden: [{ key: 'orders' }] } }, loading: false, saving: false, error: '', run: vi.fn(), refresh: vi.fn() };
    renderWithNav(<SampleRequests />, { view: 'samples', id: 'sr-1', section: 'requests' });
    expect(host.textContent).not.toContain('SecretMaison');
    expect(host.textContent).not.toContain('HiddenMillFab');
    const fulfillBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('据单寄出')) as HTMLButtonElement | undefined;
    expect(fulfillBtn).toBeDefined();
    expect(fulfillBtn?.disabled).toBe(false);
    expect(fulfillBtn?.title).not.toContain('关联订单不存在');
  });
});
