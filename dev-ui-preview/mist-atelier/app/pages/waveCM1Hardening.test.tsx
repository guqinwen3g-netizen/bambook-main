// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByLabelText, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav } from '../nav';
import { canOpenCalendarTarget } from '../runtime/derivedCalendar';
import { moduleSearchRecords, workspaceSearchRecords } from '../runtime/search';
import { FinanceLedgers } from './FinanceLedgers';
import { FxRevaluationCard } from './FinanceBankAccounts';
import { MARKET_PAGES } from './modules/MarketPages';
import { EmailsPage } from './modules/EmailsPage';
import { CustomerMailPanel } from './CustomerRelations';
import { OrderActualCostPanel } from './modules/OrderActualCostPanel';
import { BatchPurchaseEditor } from './modules/BatchPurchaseEditor';
import { RfqLedger } from './modules/SourcingRequests';
import { ShipmentsPage } from './modules/ShipmentsPage';
import { CustomsItemsBlock } from './modules/CustomsDeclarationPanel';
import { LetterOfCreditLedger } from './modules/LetterOfCredits';
import { ModuleEditorDialog, type ModuleEditorSpec } from './modules/ModuleWorkbench';

const bridge = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: { id: 'ws-cm1', revision: 12, access: { hidden: [] as Array<{ key: string }> } } as any,
  deniedPerms: new Set<string>(),
  deniedViews: new Set<string>(),
  route: { view: 'payment-vouchers', section: 'vouchers' } as any,
  run: vi.fn(async () => ({ result: { id: 'ok-1' }, revision: 13 })),
  xlsx: vi.fn(),
  csv: vi.fn(),
  go: vi.fn(),
}));

vi.mock('../runtime/workspace', () => {
  const useMistWorkspace = () => ({
    state: bridge.state,
    workspace: bridge.workspace,
    run: bridge.run,
    refresh: vi.fn(),
    error: '',
    loading: false,
    saving: false,
    pending: null,
    pendingCreate: null,
    getLiveRevision: () => bridge.workspace?.revision,
    downloadFile: vi.fn(),
    readFile: vi.fn(),
    uploadFile: vi.fn(),
  });
  return { useMistWorkspace, useOptionalMistWorkspace: useMistWorkspace };
});

vi.mock('../runtime/auth', () => {
  const useMistSession = () => ({
    user: { id: 'u-cm1', displayName: '测试专员' },
    sessionKey: 'cm1-session',
    hasPermission: (perm: string) => !bridge.deniedPerms.has(perm),
    hasRole: () => false,
    canAccessView: (view: string) => !bridge.deniedViews.has(view),
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

vi.mock('./modules/ModuleWorkbench', async importOriginal => {
  const mod = await importOriginal<typeof import('./modules/ModuleWorkbench')>();
  return {
    ...mod,
    downloadModuleXlsx: (...args: unknown[]) => bridge.xlsx(...args),
    downloadModuleCsv: (...args: unknown[]) => bridge.csv(...args),
  };
});

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function baseState(): MistState {
  let seq = 0;
  const s = createMistState({ id: () => `cm1-${++seq}`, actorName: '测试专员', actorId: 'u-cm1', now: '2026-06-15T04:00:00Z' }, 'empty');
  s.customers = [
    { id: 'c-sec', code: 'C-SEC', name: '隐秘北欧客户甲', country: 'Sweden', city: 'Stockholm', currency: 'USD', creditLimit: 0, status: 'active' } as any,
    { id: 'c-arch', code: 'C-ARCH', name: '已归档客户乙', country: 'US', city: 'NYC', currency: 'USD', creditLimit: 0, status: 'active' } as any,
  ];
  s.market.suppliers = [
    { id: 's-act', code: 'S-ACT', name: '活跃精纺厂甲', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', fileIds: [], contacts: [{ id: 'sc-1', name: '王工', role: '厂长', email: 'wang@mill.example', phone: '13800001111', primary: true }] } as any,
    { id: 's-arch', code: 'S-ARCH', name: '归档关系印染厂乙', type: '印染厂', country: '中国', defaultCurrency: 'CNY', status: 'active', fileIds: [], contacts: [{ id: 'sc-2', name: '李工', role: '经理', email: 'li@dye.example', phone: '13800002222', primary: true }] } as any,
    { id: 's-paused', code: 'S-PAU', name: '暂停合作物流商丙', type: '服务商', country: '中国', defaultCurrency: 'CNY', status: 'paused', statusFrom: '2026-05-01', blockReason: '整改中', fileIds: [], contacts: [] } as any,
  ];
  s.market.relations = [
    { id: 'rel-c-sec', name: '隐秘北欧客户甲', category: 'Customer', customerId: 'c-sec', supplierId: '', status: 'active', aliases: ['北欧甲'], contacts: [] } as any,
    { id: 'rel-c-arch', name: '已归档客户乙', category: 'Customer', customerId: 'c-arch', supplierId: '', status: 'archived', aliases: [], contacts: [] } as any,
    { id: 'rel-s-act', name: '活跃精纺厂甲', category: 'Supplier', customerId: '', supplierId: 's-act', status: 'active', aliases: [], contacts: [] } as any,
    { id: 'rel-s-arch', name: '归档关系印染厂乙', category: 'Supplier', customerId: '', supplierId: 's-arch', status: 'archived', aliases: [], contacts: [] } as any,
    { id: 'rel-fwd-ok', name: '顺畅货代代理', category: 'Agent', customerId: '', supplierId: '', status: 'active', aliases: [], contacts: [] } as any,
    { id: 'rel-fwd-hold', name: '冻结货代代理', category: 'Agent', customerId: '', supplierId: '', status: 'active', hold: { reason: '合规冻结', at: '2026-06-01T00:00:00Z', actor: '主管' }, aliases: [], contacts: [] } as any,
    { id: 'rel-fwd-sup-paused', name: '停用关联货代代理', category: 'Agent', customerId: '', supplierId: 's-paused', status: 'active', aliases: [], contacts: [] } as any,
  ];
  return s;
}

function renderNode(node: React.ReactNode) {
  act(() => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider
            value={{
              route: bridge.route,
              go: bridge.go,
              theme: 'light',
              toggleTheme: vi.fn(),
              openPalette: vi.fn(),
              openAI: vi.fn(),
            }}
          >
            {node}
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-06-20T04:00:00Z'));
  bridge.state = baseState();
  bridge.workspace = { id: 'ws-cm1', revision: 12, access: { hidden: [] } };
  bridge.deniedPerms.clear();
  bridge.deniedViews.clear();
  bridge.route = { view: 'payment-vouchers', section: 'vouchers' };
  bridge.run.mockReset();
  bridge.run.mockResolvedValue({ result: { id: 'ok-1' }, revision: 13 });
  bridge.xlsx.mockReset();
  bridge.csv.mockReset();
  bridge.go.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Wave CM1 Frontend Hardening (CM1-01..CM1-10)', () => {
  it('CM1-01: FinanceLedgers suppresses input VAT, export rebate, payables, claims, and redacts hidden counterparties in voucher preview & export', () => {
    const s = bridge.state!;
    s.fxPeriodRates = [{ id: 'fx-1', currency: 'USD', month: '2026-06', rate: '7.20', source: '中间价', actor: '财务', createdAt: '2026-06-01T00:00:00Z' } as any];
    s.invoices = [
      { id: 'inv-1', code: 'INV-2026-01', customerId: 'c-sec', customer: '隐秘北欧客户甲', currency: 'USD', amount: 1000, open: 1000, issuedAt: '2026-06-05T00:00:00Z', due: '2026-07-05', state: 'issued', writeoffs: [{ id: 'wo-1', kind: 'fee', currency: 'USD', amount: 20, reason: '隐秘北欧客户甲 银行手续费', at: '2026-06-08T00:00:00Z', actor: '财务' }] } as any,
    ];
    s.payments = [
      { id: 'pmt-1', code: 'PAY-2026-01', date: '2026-06-10', payee: '活跃精纺厂甲', currency: 'CNY', amount: 500, ref: '付给 活跃精纺厂甲 备忘', actor: '财务', createdAt: '2026-06-10T00:00:00Z' } as any,
      { id: 'pmt-refund', code: 'PAY-REF-01', date: '2026-06-11', payee: '隐秘北欧客户甲', currency: 'USD', amount: 80, ref: '索赔退款 隐秘北欧客户甲', actor: '财务', createdAt: '2026-06-11T00:00:00Z' } as any,
    ];
    s.payables = {
      bills: [
        { id: 'bill-vat', code: 'AP-VAT-01', supplierId: 's-act', supplier: '活跃精纺厂甲', invoiceNo: 'VAT-8899', invoiceType: 'vat-special', invoiceDate: '2026-06-06', due: '2026-07-06', currency: 'CNY', amount: 1130, taxAmount: 130, state: 'open', lines: [], fileIds: [], note: '', createdAt: '2026-06-06T00:00:00Z', actor: '财务' } as any,
      ],
      payments: [{ id: 'sp-1', code: 'SP-01', paymentId: 'pmt-1', supplierId: 's-act', supplier: '活跃精纺厂甲', currency: 'CNY', amount: 500, date: '2026-06-10' } as any],
      settlements: [],
      requests: [],
      plans: [],
      deductions: [{ id: 'ded-1', code: 'DED-01', billId: 'bill-vat', claimCode: 'CLM-SECRET-99', supplierId: 's-act', supplier: '活跃精纺厂甲', currency: 'CNY', amount: 100, at: '2026-06-12T00:00:00Z' } as any],
    } as any;
    s.exportRebate = {
      rates: [],
      claims: [{ id: 'reb-1', code: 'REB-2026-01', declarationNo: 'DEC-001', filedAt: '2026-06-13', expected: 260, taxable: 2000, receipts: [], lines: [] } as any],
    } as any;
    s.platform.claims = [{ id: 'clm-1', code: 'CLM-SECRET-99', invoiceId: 'inv-1', coordination: { recoveries: [] } } as any];
    s.platform.credits = [{ id: 'crd-1', code: 'CRD-SECRET-1', claimId: 'clm-1', currency: 'USD', amount: 80 } as any];
    s.platform.creditApplications = [
      { id: 'ca-1', creditId: 'crd-1', invoiceId: 'inv-1', amount: 50, at: '2026-06-14T00:00:00Z', active: true } as any,
      { id: 'ca-2', creditId: 'crd-1', paymentId: 'pmt-refund', amount: 80, at: '2026-06-11T00:00:00Z', active: true } as any,
    ];
    s.fxRevaluations = [{
      id: 'fxr-1', code: 'FXR-06', month: '2026-06', monthEnd: '2026-06-30', unrealized: 10, realized: 0, total: 10, actor: '财务', createdAt: '2026-06-30T00:00:00Z',
      lines: [
        { kind: 'payable', refId: 'bill-vat', ref: 'AP-VAT-01 · 活跃精纺厂甲', currency: 'USD', amount: 100, bookRate: 7.1, closingRate: 7.2, bookCny: 710, closingCny: 720, diff: 10 },
        { kind: 'bank', refId: 'ba-1', ref: '美元主户', currency: 'USD', amount: 100, bookRate: 7.1, closingRate: 7.2, bookCny: 710, closingCny: 720, diff: 10 },
      ],
    } as any];

    // Fixture 1: missing sensitive:tax_base + missing aftersales:read + missing suppliers:read + missing relations:read + missing invoices:read (payablesHidden)
    bridge.deniedPerms = new Set(['sensitive:tax_base', 'aftersales:read', 'suppliers:read', 'relations:read', 'invoices:read']);
    bridge.route = { view: 'payment-vouchers', id: 'vouchers' };
    renderNode(<FinanceLedgers />);
    const monthInput = getByLabelText(host, '凭证月份') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(monthInput, '2026-06');
      monthInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const text = host.textContent || '';
    expect(text).not.toContain('AP-VAT-01');
    expect(text).not.toContain('PAY-2026-01');
    expect(text).not.toContain('进项税');
    expect(text).not.toContain('REB-2026-01');
    expect(text).not.toContain('CLM-SECRET-99');
    expect(text).not.toContain('CRD-SECRET-1');
    expect(text).not.toContain('PAY-REF-01');
    expect(text).not.toContain('隐秘北欧客户甲');
    expect(text).not.toContain('活跃精纺厂甲');
    expect(text).toContain('美元主户');
    expect((getByRole(host, 'button', { name: '导出凭证 Excel' }) as HTMLButtonElement).disabled).toBe(true);
    expect(queryByRole(host, 'tab', { name: '应付账龄' })).toBeNull();
  });

  it('CM1-02: SuppliersPage gates payable/payment/RFQ/product blocks on scopes, masks hidden customer in SupplierMail, and blocks RFQ on archived relation', () => {
    const s = bridge.state!;
    const sup = s.market.suppliers[1]; // s-arch (active supplier with archived relation)
    s.payables = {
      bills: [{ id: 'b-1', code: 'AP-SUP-1', supplierId: sup.id, supplier: sup.name, invoiceDate: '2026-06-01', due: '2026-07-01', currency: 'CNY', amount: 800, open: 800, state: 'open', lines: [], fileIds: [] } as any],
      payments: [{ id: 'sp-1', code: 'SP-SUP-1', supplierId: sup.id, supplier: sup.name, currency: 'CNY', amount: 200, date: '2026-06-05' } as any],
      settlements: [], requests: [], plans: [], deductions: [],
    } as any;
    (s as any).rfqs = [{ id: 'rfq-1', code: 'RFQ-SUP-1', description: '双面呢打样询价', supplierIds: [sup.id], state: 'open', quotes: [], deadline: '2026-06-30', due: '2026-07-20', currency: 'CNY', quantity: 100, unit: '米', destination: '上海' }];
    s.market.products = [{ id: 'prod-1', sku: 'SKU-SUP-1', name: '精纺面料A', supplierId: sup.id } as any];
    s.email.messages = [{
      id: 'em-sup-1', accountId: 'acc-1', folder: 'inbox', read: false, starred: false, important: false,
      subject: '隐秘北欧客户甲 订单交期确认',
      from: { name: '隐秘北欧客户甲采购部', address: 'li@dye.example' },
      to: [{ name: '测试专员', address: 'me@co.example' }],
      cc: [], body: '正文', at: '2026-06-14T08:00:00Z',
      links: [{ kind: 'supplier', id: sup.id }], attachments: [], followUpTaskIds: [], submissions: [], category: { label: '', source: 'none' },
    } as any];

    // Deny scopes even if canAccessView returns true
    bridge.deniedPerms = new Set(['invoices:read', 'invoices:reconcile', 'vouchers:write', 'products:read', 'relations:read']);
    bridge.route = { view: 'suppliers', id: sup.id, detail: 'full' };
    const SuppliersView = MARKET_PAGES.suppliers;
    renderNode(<SuppliersView />);

    expect(host.querySelector('[data-supplier-payables]')).toBeNull();
    expect(host.querySelector('[data-supplier-payments]')).toBeNull();
    expect(host.querySelector('[data-supplier-products]')).toBeNull();
    // Procurement still allowed -> RFQ block visible, and "询价比价" disabled due to archived relation
    expect(host.querySelector('[data-supplier-rfqs]')).not.toBeNull();
    const rfqBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('询价比价')) as HTMLButtonElement | undefined;
    expect(rfqBtn?.disabled).toBe(true);
    expect(rfqBtn?.title).toContain('已归档');
    // SupplierMail masks hidden customer name
    expect(host.textContent).not.toContain('隐秘北欧客户甲');
    expect(host.textContent).toContain('已隐藏');
  });

  it('CM1-03: EmailsPage and CustomerMailPanel redact hidden counterparty names in list, reader, body, follow-up tasks, and link picker', () => {
    const s = bridge.state!;
    s.email.accounts = [{ id: 'acc-1', displayName: '主邮箱', address: 'me@co.example', kind: 'shared', aliases: [], failedFolders: [] } as any];
    s.devs = [{ id: 'dev-1', code: 'DEV-01', name: '隐秘北欧客户甲 联名开发案' } as any];
    (s as any).rfqs = [{ id: 'rfq-1', code: 'RFQ-01', description: '活跃精纺厂甲 询价说明' }];
    s.tasks = [{ id: 'tk-1', title: '跟进 活跃精纺厂甲 与 隐秘北欧客户甲 样品', due: '2026-06-25', done: false } as any];
    s.email.messages = [{
      id: 'em-1', accountId: 'acc-1', folder: 'inbox', read: false, starred: false, important: false,
      subject: '关于 活跃精纺厂甲 发给 隐秘北欧客户甲 的色卡',
      from: { name: '活跃精纺厂甲', address: 'sales@mill.example' },
      to: [{ name: '隐秘北欧客户甲', address: 'buyer@nordic.example' }],
      cc: [],
      body: '请 活跃精纺厂甲 尽快回复 隐秘北欧客户甲 的报价。',
      at: '2026-06-15T06:00:00Z',
      links: [{ kind: 'customer', id: 'c-sec' }, { kind: 'supplier', id: 's-act' }],
      attachments: [], followUpTaskIds: ['tk-1'], submissions: [], category: { label: '', source: 'none' },
    } as any];

    bridge.deniedPerms = new Set(['suppliers:read', 'relations:read']);
    bridge.route = { view: 'emails', id: 'em-1' };
    renderNode(<EmailsPage />);
    const mailText = host.textContent || '';
    expect(mailText).not.toContain('活跃精纺厂甲');
    expect(mailText).not.toContain('隐秘北欧客户甲');
    expect(mailText).toContain('已隐藏');

    // CustomerMailPanel excludes bilateral hidden-supplier mail and masks hidden supplier name in customer mail when !suppliers:read
    s.email.messages.push({
      id: 'em-2', accountId: 'acc-1', folder: 'inbox', read: true, starred: false, important: false,
      subject: '客户来信提及 活跃精纺厂甲 工艺参考',
      from: { name: '隐秘北欧客户甲', address: 'buyer@nordic.example' },
      to: [{ name: '主邮箱', address: 'me@co.example' }],
      cc: [],
      body: '参考 活跃精纺厂甲 的样布手感。',
      at: '2026-06-16T06:00:00Z',
      links: [{ kind: 'customer', id: 'c-sec' }],
      attachments: [], followUpTaskIds: [], submissions: [], category: { label: '', source: 'none' },
    } as any);
    bridge.deniedPerms = new Set(['suppliers:read']);
    renderNode(<CustomerMailPanel customer={s.customers[0]} state={s} />);
    const panelText = host.textContent || '';
    expect(panelText).not.toContain('活跃精纺厂甲');
    expect(panelText).not.toContain('色卡');
    expect(panelText).toContain('客户来信提及');
    expect(panelText).toContain('已隐藏');
  });

  it('CM1-04: FxRevaluationCard hides payable/supplierUnapplied lines when payablesHidden and redacts note & void reason', () => {
    const s = bridge.state!;
    s.fxRevaluations = [{
      id: 'fxr-cm4', code: 'FXR-CM4', month: '2026-05', monthEnd: '2026-05-31',
      unrealized: 15, realized: 0, total: 15, actor: '财务', createdAt: '2026-05-31T00:00:00Z',
      note: '含 活跃精纺厂甲 调汇备注',
      voided: { reason: '活跃精纺厂甲 金额重算', actor: '主管', at: '2026-06-01T00:00:00Z' },
      lines: [
        { kind: 'payable', refId: 'ap-1', ref: 'AP-99 · 活跃精纺厂甲', currency: 'USD', amount: 500, bookRate: 7.1, closingRate: 7.2, bookCny: 3550, closingCny: 3600, diff: -50 },
        { kind: 'supplierUnapplied', refId: 'sp-1', ref: 'SP-99 · 活跃精纺厂甲', currency: 'USD', amount: 100, bookRate: 7.1, closingRate: 7.2, bookCny: 710, closingCny: 720, diff: 10 },
        { kind: 'bank', refId: 'ba-1', ref: '美元基本户', currency: 'USD', amount: 200, bookRate: 7.1, closingRate: 7.2, bookCny: 1420, closingCny: 1440, diff: 20 },
      ],
    } as any];

    bridge.deniedPerms = new Set(['invoices:read', 'suppliers:read']);
    renderNode(<FxRevaluationCard />);
    expect(host.textContent).not.toContain('活跃精纺厂甲');
    expect(host.textContent).toContain('FXR-CM4');

    // Open detail dialog -> payable/supplierUnapplied lines must be omitted while bank line remains
    const row = [...host.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('FXR-CM4')) as HTMLElement;
    act(() => row.click());
    const dialog = getByRole(document.body, 'dialog');
    expect(dialog.textContent).toContain('美元基本户');
    expect(dialog.textContent).not.toContain('AP-99');
    expect(dialog.textContent).not.toContain('SP-99');
    expect(dialog.textContent).not.toContain('活跃精纺厂甲');
  });

  it('CM1-05 & CM1-06: derivedCalendar section rules & search relations/crm decoupling', () => {
    const s = bridge.state!;
    // CM1-05: customs?section=rebate works for tax:read-only and respects hidden exportRebate
    expect(canOpenCalendarTarget({ view: 'customs', section: 'rebate', id: 'reb-1' }, { state: s, hasPermission: p => p === 'tax:read' })).toBe(true);
    expect(canOpenCalendarTarget({ view: 'customs', section: 'rebate', id: 'reb-1' }, { state: s, hiddenSections: new Set(['exportRebate']), hasPermission: () => true })).toBe(false);
    // CM1-05: payment-vouchers?section=accounts requires vouchers:write & !hidden bankAccounts
    expect(canOpenCalendarTarget({ view: 'payment-vouchers', section: 'accounts' }, { state: s, hasPermission: p => p === 'vouchers:write' })).toBe(true);
    expect(canOpenCalendarTarget({ view: 'payment-vouchers', section: 'accounts' }, { state: s, hasPermission: p => p === 'vouchers:read' || p === 'invoices:read' })).toBe(false);
    expect(canOpenCalendarTarget({ view: 'payment-vouchers', section: 'accounts' }, { state: s, hiddenSections: new Set(['bankAccounts']), hasPermission: () => true })).toBe(false);
    // CM1-05: crm customer target allows relations:read-only, while opportunities/followups require crm:read & !hidden crm
    expect(canOpenCalendarTarget({ view: 'crm', id: 'c-sec' }, { state: s, hasPermission: p => p === 'relations:read' })).toBe(true);
    expect(canOpenCalendarTarget({ view: 'crm', id: 'c-sec', section: 'opportunities' }, { state: s, hasPermission: p => p === 'relations:read' })).toBe(false);
    expect(canOpenCalendarTarget({ view: 'crm', id: 'c-sec', section: 'followups' }, { state: s, hiddenSections: new Set(['crm']), hasPermission: () => true })).toBe(false);

    // CM1-05: payables:* compound section must also obey payablesHidden & payables scopes
    expect(canOpenCalendarTarget({ view: 'payment-vouchers', section: 'payables:supplier:s-act' }, { state: s, hiddenSections: new Set(['payables']), hasPermission: () => true })).toBe(false);
    expect(canOpenCalendarTarget({ view: 'payment-vouchers', section: 'payables:sources' }, { state: s, hasPermission: p => p === 'vouchers:read' })).toBe(false);

    // CM1-06: hiddenSections(['relations']) hides all relations including Agent; hiddenSections(['crm']) still indexes customers
    const hiddenRel = moduleSearchRecords(s, () => true, { hiddenSections: new Set(['relations']), canReadCustomers: true, canReadSuppliers: true });
    expect(hiddenRel.some(r => r.view === 'relations')).toBe(false);
    expect(hiddenRel.some(r => r.label.includes('顺畅货代代理'))).toBe(false);

    const hiddenCrm = workspaceSearchRecords(s, () => true, { hiddenSections: new Set(['crm']), canReadCustomers: true, canReadSuppliers: true });
    expect(hiddenCrm.some(r => r.group === '客户' && r.id === 'c-sec')).toBe(true);
  });

  it('CM1-07: OrderActualCostPanel excludes archived-relation supplier and blocks invalid CNY taxAmount pre-submit', () => {
    const s = bridge.state!;
    s.orderCosts = {
      expenses: [{
        id: 'exp-1', code: 'EXP-01', category: 'freight', vendor: '归档关系印染厂乙', ref: 'INV-F1',
        currency: 'CNY', amount: 100, date: '2026-06-10', scope: 'order', basis: 'manual',
        shares: [{ orderId: 'o-1', orderCode: 'SO-1', amount: 100 }], actor: '财务', createdAt: '2026-06-10T00:00:00Z',
      } as any],
    };
    renderNode(<OrderActualCostPanel state={s} asOf="2026-06-20" canWrite={true} run={bridge.run} materialCostBasis={{} as any} claimCostBasis={{} as any} />);
    const btn = getByRole(host, 'button', { name: '转应付 EXP-01' });
    act(() => btn.click());
    const dialog = getByRole(document.body, 'dialog');
    const supSelect = getByLabelText(dialog, '收款供应商') as HTMLSelectElement;
    const optionValues = [...supSelect.options].map(o => o.value);
    expect(optionValues).toContain('s-act');
    expect(optionValues).not.toContain('s-arch');
    expect(supSelect.value).toBe(''); // archived supplier was NOT auto-matched

    // Select valid supplier + due date, then test invalid tax amounts
    act(() => {
      fireEvent.change(supSelect, { target: { value: 's-act' } });
      fireEvent.change(getByLabelText(dialog, '付款到期日'), { target: { value: '2026-06-30' } });
    });
    const taxInput = getByLabelText(dialog, '税额') as HTMLInputElement;
    expect(taxInput.min).toBe('0');
    const submitBtn = getByRole(dialog, 'button', { name: '转应付' }) as HTMLButtonElement;

    for (const badTax of ['-1', '10.123', '100', '120']) {
      act(() => { fireEvent.change(taxInput, { target: { value: badTax } }); });
      expect(submitBtn.disabled).toBe(true);
    }
    act(() => { fireEvent.change(taxInput, { target: { value: '13.00' } }); });
    expect(submitBtn.disabled).toBe(false);
  });

  it('CM1-08: BatchPurchaseEditor and RfqLedger exclude archived-relation supplier and disable RFQ award while keeping cancel/unaward enabled', () => {
    const s = bridge.state!;
    s.orders = [
      { id: 'o-1', code: 'SO-01', customerId: 'c-sec', customer: '隐秘北欧客户甲', type: 'fabric', currency: 'USD', due: '2026-08-01', governance: { status: 'approved', contract: { paymentMethod: 'TT' } } } as any,
    ];
    s.orderLines = [
      { id: 'ol-1', orderId: 'o-1', style: 'F-01', name: '精纺面料', qty: 100, unit: '米' } as any,
      { id: 'ol-2', orderId: 'o-1', style: 'F-02', name: '精纺面料2', qty: 200, unit: '米' } as any,
    ];
    renderNode(<BatchPurchaseEditor state={s} domain="fabric" onClose={vi.fn()} onDone={vi.fn()} run={bridge.run} />);
    const selects = [...host.querySelectorAll('select')];
    const allOptions = selects.flatMap(sel => [...sel.options].map(o => o.value));
    expect(allOptions).toContain('s-act');
    expect(allOptions).not.toContain('s-arch');

    // RfqLedger: archived supplier quote has award button disabled, cancel stays enabled
    (s as any).rfqs = [{
      id: 'rfq-arch', code: 'RFQ-ARCH', orderId: 'o-1', lineId: 'ol-1', domain: 'fabric', kind: 'material', materialKind: 'fabric',
      description: '面料询价', quantity: 100, unit: '米', currency: 'CNY', due: '2026-07-20', destination: '上海', deadline: '2026-06-30',
      state: 'open', supplierIds: ['s-arch'],
      quotes: [{ id: 'q-arch', supplierId: 's-arch', supplier: '归档关系印染厂乙', price: 25, currency: 'CNY', moq: 50, promisedDue: '2026-07-15', terms: '月结30天', validUntil: '2026-07-30', declined: false, at: '2026-06-15T00:00:00Z' }],
    }];
    renderNode(<RfqLedger state={s} day="2026-06-20" domain="fabric" needle="" can={true} locked={false} loading={false} selectedId="rfq-arch" open={vi.fn()} run={bridge.run} onPurchase={vi.fn()} />);
    const awardBtn = getByRole(host, 'button', { name: '定标 归档关系印染厂乙' }) as HTMLButtonElement;
    expect(awardBtn.disabled).toBe(true);
    expect(awardBtn.title).toContain('已归档');
    const cancelBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('取消询价')) as HTMLButtonElement | undefined;
    expect(cancelBtn?.disabled).toBe(false);
  });

  it('CM1-09: ShipmentsPage filters held & paused-supplier forwarders and masks forwarder/broker in UI & Customs Excel export', () => {
    const s = bridge.state!;
    s.orders = [
      { id: 'o-sh', code: 'SO-SH', customerId: 'c-sec', customer: '隐秘北欧客户甲', type: 'garment', currency: 'USD', due: '2026-08-01', governance: { status: 'approved', contract: { paymentMethod: 'TT', tradeScope: 'export' } } } as any,
    ];
    s.orderLines = [{ id: 'ol-sh', orderId: 'o-sh', style: 'G-01', name: '大衣', qty: 10, price: 100, unit: '件' } as any];
    s.fulfillment.shipments = [{
      id: 'sh-1', code: 'SHP-01', domain: 'garment', customerId: 'c-sec', customer: '隐秘北欧客户甲', consignee: '隐秘收货方',
      mode: 'sea', portOfLoading: 'Shanghai', portOfDischarge: 'Gothenburg', incoterm: 'FOB', plannedDate: '2026-07-01',
      booking: 'BK-01', state: 'preparing', handoff: true, accepted: { at: '2026-06-15T00:00:00Z', actor: '后勤' }, requestedBy: '业务员',
      lines: [{ orderId: 'o-sh', lineId: 'ol-sh', quantity: 10 }],
      fileIds: [],
      transport: { vessel: 'MSC-1', voyage: 'V1', etd: '2026-07-01', eta: '2026-08-01', cutoff: '2026-06-28', forwarder: '机密货代物流', containers: [], mainMark: '', sideMark: '' },
    } as any];
    s.fulfillment.customs = [{
      id: 'cus-1', code: 'CUS-01', shipmentId: 'sh-1', status: 'draft', broker: '机密报关行', hsCode: '6201110000',
      tradeMode: '一般贸易', origin: '中国', declarationNo: '', declaredAt: '', clearedAt: '', evidence: '', note: '', fileIds: [],
      items: [{ no: 1, hsCode: '6201110000', declaredName: '羊毛大衣', elements: '机织', quantity: 10, unit: '件', legalQty: 10, legalUnit: '件', unitPrice: 100, amount: 1000, currency: 'USD', origin: '中国', destination: '瑞典' }],
    } as any];

    // 1. With full permissions, transport picker only includes active unheld available-supplier forwarder
    bridge.route = { view: 'shipments', id: 'sh-1', detail: 'full' };
    renderNode(<ShipmentsPage />);
    const transportBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('更新运输安排')) as HTMLButtonElement;
    act(() => transportBtn.click());
    const dialog = getByRole(document.body, 'dialog');
    const fwdSelect = getByLabelText(dialog, '货代（关系智库）') as HTMLSelectElement;
    const fwdValues = [...fwdSelect.options].map(o => o.value);
    expect(fwdValues).toContain('rel-fwd-ok');
    expect(fwdValues).not.toContain('rel-fwd-hold');
    expect(fwdValues).not.toContain('rel-fwd-sup-paused');
    // Close dialog then re-render without suppliers:read -> forwarder masked in detail
    act(() => getByRole(dialog, 'button', { name: '取消' }).click());
    bridge.deniedPerms = new Set(['suppliers:read']);
    renderNode(<ShipmentsPage />);
    expect(host.textContent).not.toContain('机密货代物流');
    expect(host.textContent).toContain('已隐藏');

    // 2. CustomsItemsBlock Excel export masks broker when !suppliers:read
    renderNode(<CustomsItemsBlock record={s.fulfillment.customs[0]} state={s} can={true} locked={false} run={bridge.run} open={vi.fn()} onClassify={vi.fn()} />);
    act(() => getByRole(host, 'button', { name: '导出商品项 Excel' }).click());
    expect(bridge.xlsx).toHaveBeenCalledTimes(1);
    const headerSheet = bridge.xlsx.mock.calls[0][1][1];
    const brokerRow = headerSheet.rows.find((r: unknown[]) => r[0] === '报关行');
    expect(brokerRow[1]).toBe('已隐藏');
  });

  it('CM1-10: LetterOfCredits filters archived customer orders, enforces 2-decimal precision, and blocks presentation exceeding availMinor', async () => {
    const s = bridge.state!;
    s.orders = [
      { id: 'o-lc-ok', code: 'SO-LC-OK', customerId: 'c-sec', customer: '隐秘北欧客户甲', type: 'garment', currency: 'USD', due: '2026-08-01', governance: { status: 'approved', contract: { paymentMethod: 'LC', kind: 'external' } } } as any,
      { id: 'o-lc-arch', code: 'SO-LC-ARCH', customerId: 'c-arch', customer: '已归档客户乙', type: 'garment', currency: 'USD', due: '2026-08-01', governance: { status: 'approved', contract: { paymentMethod: 'LC', kind: 'external' } } } as any,
    ];
    s.orderLines = [{ id: 'ol-lc', orderId: 'o-lc-ok', style: 'G-LC', name: '外套', qty: 100, unit: '件' } as any];
    s.fulfillment.shipments = [{
      id: 'sh-lc', code: 'SHP-LC', domain: 'garment', customerId: 'c-sec', customer: '隐秘北欧客户甲',
      portOfLoading: 'Shanghai', portOfDischarge: 'Gothenburg', state: 'departed', departedAt: '2026-06-18T00:00:00Z',
      lines: [{ orderId: 'o-lc-ok', lineId: 'ol-lc', quantity: 100 }],
    } as any];
    (s as any).letterOfCredits = [{
      id: 'lc-1', code: 'LC-01', lcNo: 'LC-NO-001', customerId: 'c-sec', customer: '隐秘北欧客户甲', orderIds: ['o-lc-ok'],
      issuingBank: 'SEB', advisingBank: 'BOC', confirmed: false, availableBy: 'sight', currency: 'USD', amount: 1000, tolerancePct: 0,
      issueDate: '2026-06-01', latestShipmentDate: '2026-07-01', expiryDate: '2026-07-20', expiryPlace: 'China', presentationDays: 21,
      partialShipment: true, transhipment: true, documentsRequired: 'CI/PL', note: '', amendments: [], presentations: [], fileIds: [],
    }];

    let activeSpec: ModuleEditorSpec | null = null;
    const Host = () => {
      const [spec, setSpec] = React.useState<ModuleEditorSpec | null>(null);
      activeSpec = spec;
      return <>
        <LetterOfCreditLedger state={s} domain="garment" needle="" can={true} locked={false} loading={false} open={setSpec} run={bridge.run} />
        <ModuleEditorDialog spec={spec} onClose={() => setSpec(null)} />
      </>;
    };
    renderNode(<Host />);

    // Archived customer's approved L/C order stays visible in read-only tracking table while excluded from createSpec
    expect(host.textContent).toContain('SO-LC-ARCH');
    // 1. Create L/C: archived customer order excluded, 3-decimal amount rejected
    act(() => getByRole(host, 'button', { name: '登记信用证' }).click());
    expect(activeSpec).not.toBeNull();
    expect(activeSpec!.fields.some(f => f.key === 'order:o-lc-ok')).toBe(true);
    expect(activeSpec!.fields.some(f => f.key === 'order:o-lc-arch')).toBe(false);
    await expect(Promise.resolve().then(() => activeSpec!.submit({
      ...activeSpec!.initialValues, lcNo: 'LC-NEW', issuingBank: 'SEB', amount: '100.123',
      latestShipmentDate: '2026-07-01', expiryDate: '2026-07-20',
    }))).rejects.toThrow('两位小数');
    await expect(Promise.resolve().then(() => activeSpec!.submit({
      ...activeSpec!.initialValues, lcNo: 'LC-NEW', issuingBank: 'SEB', amount: '0',
      latestShipmentDate: '2026-07-01', expiryDate: '2026-07-20',
    }))).rejects.toThrow('大于 0');

    // Close create dialog and select existing LC-01 -> test presentation exceeding availMinor vs exact availMinor
    act(() => getByRole(getByRole(document.body, 'dialog'), 'button', { name: '取消' }).click());
    const lcRow = [...host.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('LC-NO-001')) as HTMLElement;
    act(() => lcRow.click());
    const presentBtn = [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('登记交单')) as HTMLButtonElement;
    act(() => presentBtn.click());
    expect(activeSpec?.title).toBe('登记交单');
    await expect(Promise.resolve().then(() => activeSpec!.submit({
      ...activeSpec!.initialValues, shipmentId: 'sh-lc', amount: '1000.01', documents: 'CI',
    }))).rejects.toThrow('可用余额');
    await act(async () => {
      await activeSpec!.submit({
        ...activeSpec!.initialValues, shipmentId: 'sh-lc', amount: '1000.00', documents: 'CI',
      });
    });
    expect(bridge.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'lc.present' }), expect.anything());
  });
});
