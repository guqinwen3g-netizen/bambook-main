// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { Nav, type MistRoute } from '../../nav';
import { readNoOpeningBalanceConfirmed, setupItems } from '../SetupChecklist';
import { DataCenterPage, platformDataIssueChecks, platformDataIssues } from './DataCenterPage';
import { GENERATED_EXPORT_EVENT, type GeneratedExportRequest } from '../../runtime/exportRequests';
import { isDomesticShipment } from '../../../../../server/src/shared/mistDomesticTrade';
import { mistInvoiceCustomerId } from '../../../../../server/src/shared/mistOpeningBalance';

const bridge = vi.hoisted(() => ({
  workspace: null as any,
  permissions: null as Set<string> | null,
  denyViews: new Set<string>(),
}));

vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.workspace }));
vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({
    user: { id: 'admin-1', displayName: '张岚' },
    sessionKey: 'dc-session',
    hasPermission: (scope: string) => bridge.permissions === null || bridge.permissions.has(scope),
    hasRole: () => false,
    canAccessView: (view: string) => !bridge.denyViews.has(view),
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
let state: MistState;
const go = vi.fn();

beforeEach(() => {
  localStorage.clear();
  go.mockReset();
  let n = 0;
  const ctx: MistContext = { id: () => `dc-${++n}`, actorName: '张岚', now: '2026-12-12T04:00:00.000Z' };
  state = createMistState(ctx, 'empty');
  bridge.permissions = null;
  bridge.denyViews.clear();
  bridge.workspace = {
    state,
    workspace: { id: 'ws-day1', name: '雾织新公司', revision: 1 },
    loading: false,
    saving: false,
    error: '',
    pending: null,
    run: vi.fn(async () => ({ result: { imported: 0 } })),
    refresh: vi.fn(),
    recover: vi.fn(),
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  localStorage.clear();
});

async function renderPage(route: MistRoute) {
  await act(async () => {
    root!.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider
            value={{
              route,
              go,
              theme: 'light',
              toggleTheme: vi.fn(),
              openPalette: vi.fn(),
              openAI: vi.fn(),
            }}
          >
            <DataCenterPage />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });
}

describe('W31 DataCenterPage one-stop onboarding import and no-opening-balance confirmation', () => {
  it('opens the one-stop import panel directly on route.section === "import" with ordered import entries and AI guide anchors', async () => {
    await renderPage({ view: 'data-center', section: 'import' });

    expect(host.textContent).toContain('基础资料与期初账款一站式迁入');
    expect(host.querySelector('[data-ai-guide="data-center.import"]')).not.toBeNull();
    expect(host.querySelector('[data-ai-guide="data-center.no-opening"]')).not.toBeNull();

    const orderedButtons = [...host.querySelectorAll('button')].map(b => b.textContent?.trim() || '');
    const customerIdx = orderedButtons.indexOf('导入客户');
    const supplierIdx = orderedButtons.indexOf('导入供应商');
    const productIdx = orderedButtons.indexOf('导入产品档案');
    const arIdx = orderedButtons.indexOf('导入期初应收');
    const apIdx = orderedButtons.indexOf('导入期初应付');
    expect(customerIdx).toBeGreaterThan(-1);
    expect(supplierIdx).toBeGreaterThan(customerIdx);
    expect(productIdx).toBeGreaterThan(supplierIdx);
    expect(arIdx).toBeGreaterThan(productIdx);
    expect(apIdx).toBeGreaterThan(arIdx);
  });

  it('respects module write permissions for each import step', async () => {
    // Finance-only writer: only opening receivable/payable buttons are rendered
    bridge.permissions = new Set(['invoices:write']);
    await renderPage({ view: 'data-center', section: 'import' });

    const labels = [...host.querySelectorAll('button')].map(b => b.textContent?.trim() || '');
    expect(labels).not.toContain('导入客户');
    expect(labels).not.toContain('导入供应商');
    expect(labels).not.toContain('导入产品档案');
    expect(labels).toContain('导入期初应收');
    expect(labels).toContain('导入期初应付');
    expect(host.textContent).toContain('无写入权限');
  });

  it('persists no-historical-opening-balance toggle and clears SetupChecklist opening item', async () => {
    await renderPage({ view: 'data-center', section: 'import' });

    const toggle = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(toggle).toBeTruthy();
    expect(toggle.checked).toBe(false);
    expect(setupItems(state, bridge.workspace.workspace, () => true, { userId: 'admin-1' }).find(i => i.id === 'opening')?.done).toBe(false);

    await act(async () => {
      toggle.click();
    });

    expect(toggle.checked).toBe(true);
    expect(readNoOpeningBalanceConfirmed('ws-day1', 'admin-1')).toBe(true);
    expect(readNoOpeningBalanceConfirmed('ws-day1', 'other-user')).toBe(false);
    expect(setupItems(state, bridge.workspace.workspace, () => true, { userId: 'admin-1' }).find(i => i.id === 'opening')?.done).toBe(true);
    expect(host.textContent).toContain('已确认无旧账');
  });

  it('disables the no-opening toggle when user lacks admin/invoice permissions or ledger records already exist', async () => {
    bridge.permissions = new Set(['orders:read']);
    await renderPage({ view: 'data-center', section: 'import' });
    const deniedToggle = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(deniedToggle.disabled).toBe(true);

    bridge.permissions = null;
  bridge.denyViews.clear();
    state.invoices.push({
      id: 'inv-1', code: 'INV-1', orderId: 'ord-1', customer: '客户甲', currency: 'USD',
      amount: 1000, open: 1000, due: '2026-12-31', issuedAt: '2026-12-01',
    } as any);
    await renderPage({ view: 'data-center', section: 'import' });
    const ledgerToggle = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(ledgerToggle.disabled).toBe(true);
    expect(host.textContent).toContain('已有账款记录');
  });

  it('exposes data-center.import CTA on overview tab and switches to import tab on click', async () => {
    await renderPage({ view: 'data-center' });

    const cta = host.querySelector<HTMLButtonElement>('[data-ai-guide="data-center.import"]')!;
    expect(cta).toBeTruthy();
    await act(async () => {
      cta.click();
    });

    expect(go).toHaveBeenCalledWith('data-center', undefined, { section: 'import' });
    expect(host.textContent).toContain('基础资料与期初账款一站式迁入');
  });

  it('W32 W31-NEW-4 & 5: translates all 16 overview integrity checks in en-US and keeps step numbers nowrap', async () => {
    await ensureEnglishCatalogue();
    act(() => setInterfaceLanguage('en-US'));
    try {
      await renderPage({ view: 'data-center' });
      const emptyTexts = [...host.querySelectorAll('.mist-empty')].map(el => el.textContent ?? '');
      const integrityEmpty = emptyTexts.find(t => t.includes('Checked 16 link categories')) ?? '';
      expect(integrityEmpty).toContain('Order line → Order, Invoice → Order, Reconciliation → Invoice / Receipt');
      expect(integrityEmpty).toContain('QC task → Source record');
      expect(integrityEmpty).toContain('Supplier bill → Supplier');
      expect(integrityEmpty).toContain('Supplier bill → PO');
      expect(integrityEmpty).toContain('Quote → Customer');
      expect(/[\u4e00-\u9fff]/.test(integrityEmpty)).toBe(false);

      await renderPage({ view: 'data-center', section: 'import' });
      const stepMonos = [...host.querySelectorAll('.mist-mono')].filter(el => /^0[1-5]$/.test(el.textContent?.trim() ?? ''));
      expect(stepMonos).toHaveLength(5);
      for (const mono of stepMonos) {
        expect((mono.parentElement as HTMLElement | null)?.style.whiteSpace).toBe('nowrap');
      }
    } finally {
      act(() => setInterfaceLanguage('zh-CN'));
    }
  });

  it('W33 P1-6: validates devId and sampleRequestId invoices against devs and sampleRequests without false order-missing alarms', () => {
    state.devs.push({ id: 'dev-1', code: 'DEV-1', name: '秋冬羊毛样', customerId: 'c-1' } as any);
    state.sampleRequests = [{ id: 'sr-1', code: 'SR-1', customerId: 'c-1', customer: 'Nordic' } as any];
    state.customers.push({ id: 'c-1', name: 'Nordic' } as any);
    state.invoices.push(
      { id: 'inv-dev-ok', code: 'INV-DEV-OK', orderId: '', order: 'DEV-1', devId: 'dev-1', customerId: 'c-1', customer: 'Nordic', currency: 'USD', amount: 300, open: 300, due: '2026-12-31' } as any,
      { id: 'inv-sr-ok', code: 'INV-SR-OK', orderId: '', order: 'SR-1', sampleRequestId: 'sr-1', customerId: 'c-1', customer: 'Nordic', currency: 'USD', amount: 80, open: 80, due: '2026-12-31' } as any,
      { id: 'inv-open', code: 'INV-OPEN', orderId: '', order: '', opening: { originalAmount: 500, note: '期初', registeredAt: '2026-12-01', registeredBy: '张岚' }, customerId: 'c-1', customer: 'Nordic', currency: 'USD', amount: 500, open: 500, due: '2026-12-31' } as any,
    );

    expect(platformDataIssues(state)).toEqual([]);

    // Broken devId, broken sampleRequestId, and broken regular orderId are each reported accurately
    state.invoices.push(
      { id: 'inv-dev-bad', code: 'INV-DEV-BAD', orderId: '', order: 'DEV-404', devId: 'dev-missing', customerId: 'c-1', customer: 'Nordic', currency: 'USD', amount: 120, open: 120, due: '2026-12-31' } as any,
      { id: 'inv-sr-bad', code: 'INV-SR-BAD', orderId: '', order: 'SR-404', sampleRequestId: 'sr-missing', customerId: 'c-1', customer: 'Nordic', currency: 'USD', amount: 50, open: 50, due: '2026-12-31' } as any,
      { id: 'inv-ord-bad', code: 'INV-ORD-BAD', orderId: 'ord-missing', order: 'SO-404', customerId: 'c-1', customer: 'Nordic', currency: 'USD', amount: 1000, open: 1000, due: '2026-12-31' } as any,
    );

    const issues = platformDataIssues(state);
    expect(issues).toEqual([
      { id: 'invoice:inv-dev-bad', kind: '发票', code: 'INV-DEV-BAD', detail: '关联开发案不可见或不存在' },
      { id: 'invoice:inv-sr-bad', kind: '发票', code: 'INV-SR-BAD', detail: '关联索样申请不可见或不存在' },
      { id: 'invoice:inv-ord-bad', kind: '发票', code: 'INV-ORD-BAD', detail: '关联订单不可见或不存在' },
    ]);

    // When products section is hidden by read scope, devId/sampleRequestId invoices must not raise false alarms
    const scopedIssues = platformDataIssues(state, { hidden: ['products'] });
    expect(scopedIssues).toEqual([
      { id: 'invoice:inv-ord-bad', kind: '发票', code: 'INV-ORD-BAD', detail: '关联订单不可见或不存在' },
    ]);
  });

  it('W33 P1-6: localizes DataCenter overview tables, integrity issue list, and exported CSV headers/cells in en-US', async () => {
    await ensureEnglishCatalogue();
    state.customers.push({ id: 'c-1', name: 'Nordic' } as any);
    state.invoices.push({
      id: 'inv-bad', code: 'INV-BAD-EN', orderId: 'ord-missing', order: 'SO-404',
      customerId: 'c-1', customer: 'Nordic', currency: 'USD', amount: 200, open: 200, due: '2026-12-31',
    } as any);

    const capturedBlobs: Blob[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      if (blob instanceof Blob) capturedBlobs.push(blob);
      return 'blob:mock-csv';
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();

    let exportReq: GeneratedExportRequest | undefined;
    const onExport = (event: Event) => {
      event.preventDefault();
      exportReq = (event as CustomEvent<GeneratedExportRequest>).detail;
    };
    document.addEventListener(GENERATED_EXPORT_EVENT, onExport);

    act(() => setInterfaceLanguage('en-US'));
    try {
      await renderPage({ view: 'data-center' });

      const tables = host.querySelectorAll('[role="table"], table');
      const businessTable = tables[0];
      expect(businessTable?.textContent).toContain('Orders');
      expect(businessTable?.textContent).toContain('Customer');
      expect(businessTable?.textContent).toContain('Invoice');
      expect(businessTable?.textContent).toContain('Purchase contract');
      expect(businessTable?.textContent).not.toContain('订单');
      expect(businessTable?.textContent).not.toContain('采购合同');

      const integrityTable = tables[1];
      expect(integrityTable?.textContent).toContain('Invoice');
      expect(integrityTable?.textContent).toContain('INV-BAD-EN');
      expect(integrityTable?.textContent).toContain('Linked order is unavailable or missing');
      expect(integrityTable?.textContent).not.toContain('关联订单不可见或不存在');

      const exportBtn = host.querySelector<HTMLButtonElement>('[data-ai-guide="data-center.export-issues"]')!;
      expect(exportBtn.disabled).toBe(false);
      await act(async () => {
        exportBtn.click();
      });
      expect(exportReq).toBeTruthy();
      expect(exportReq!.rowCount).toBe(1);
      await exportReq!.run();
      expect(capturedBlobs.length).toBe(1);
      const csvText = await capturedBlobs[0].text();
      expect(csvText).toContain('"Object","Identifier","Issue"');
      expect(csvText).toContain('"Invoice","INV-BAD-EN","Linked order is unavailable or missing"');
    } finally {
      document.removeEventListener(GENERATED_EXPORT_EVENT, onExport);
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      act(() => setInterfaceLanguage('zh-CN'));
    }
  });

  it('W45 Track C: skips base and extended checks when hidden: ["orders", "customs"] or rowScoped: true without false alarms or false green lights', async () => {
    state.customers.push({ id: 'c-1', name: 'Nordic' } as any);
    state.market.suppliers.push({ id: 'sup-1', name: '良织厂' } as any);
    state.orderLines.push({ id: 'line-1', orderId: 'ord-hidden', style: 'ST-01', name: '羊毛大衣' } as any);
    state.invoices.push({
      id: 'inv-1', code: 'INV-1', orderId: 'ord-hidden', order: 'SO-HIDDEN',
      customerId: 'c-1', customer: 'Nordic', currency: 'USD', amount: 1000, open: 1000, due: '2026-12-31',
    } as any);
    state.receipts.push({ id: 'rc-1', code: 'RC-1', accountId: '' } as any);
    state.bankAccounts = [{ id: 'acc-1', name: '主账户' } as any];
    state.allocations.push({ id: 'alloc-1', invoiceId: 'inv-1', receiptId: 'rc-1' } as any);
    state.fulfillment.purchases.push({
      id: 'po-1', code: 'PO-1', orderId: 'ord-hidden', state: 'approved', supplierId: 'sup-1',
    } as any);
    state.fulfillment.shipments.push({
      id: 'shp-1', code: 'SHP-1', state: 'departed',
    } as any);
    state.productions.push({ id: 'prod-1', code: 'FUL-1', orderId: 'ord-hidden' } as any);

    // 1. Full company-wide scope: all 16 checks run and every broken link is reported (0 regression)
    expect(platformDataIssueChecks(state)).toEqual([
      '订单条目→订单', '发票→订单', '核销明细→发票/到账', '采购合同→订单', '出运→CI', '到账流水→公司账户',
      '生产→订单', '生产→采购合同', '单据→出运', '订单→客户', '采购合同→供应商', '发票→客户', '质检任务→来源对象',
      '供应商票据→供应商', '供应商票据→采购合同', '报价→客户',
    ]);
    expect(platformDataIssues(state).map(i => `${i.kind}:${i.code}`)).toEqual([
      '订单条目:ST-01', '发票:INV-1', '采购合同:PO-1', '出运:SHP-1', '到账流水:RC-1', '生产:FUL-1',
    ]);

    // 2. hidden: ['orders', 'customs']: no false order-missing or CI-missing alarms, and skipped checks are omitted
    const hiddenScope = { hidden: ['orders', 'customs'] as const };
    const hiddenIssues = platformDataIssues(state, hiddenScope);
    expect(hiddenIssues.map(i => `${i.kind}:${i.code}`)).toEqual(['到账流水:RC-1']);
    expect(hiddenIssues.some(i => i.detail.includes('关联订单不可见或不存在'))).toBe(false);
    expect(hiddenIssues.some(i => i.detail.includes('已离港但没有有效的 CI'))).toBe(false);
    expect(platformDataIssueChecks(state, hiddenScope)).toEqual([
      '核销明细→发票/到账', '到账流水→公司账户', '生产→采购合同', '采购合同→供应商', '发票→客户',
      '供应商票据→供应商', '供应商票据→采购合同', '报价→客户',
    ]);

    // 3. UI rendering with hidden orders + customs + bankAccounts shows 0 issues and exact executed check count
    bridge.workspace.workspace = {
      ...bridge.workspace.workspace,
      access: {
        hidden: [{ key: 'orders' }, { key: 'customs' }, { key: 'bankAccounts' }],
      },
    };
    await renderPage({ view: 'data-center' });
    expect(host.textContent).toContain('已检查 7 类关联，未发现问题');
    expect(host.textContent).not.toContain('订单条目→订单');
    expect(host.textContent).not.toContain('出运→CI');
    expect(host.textContent).not.toContain('关联订单不可见或不存在');
    expect(host.textContent).not.toContain('已离港但没有有效的 CI');

    // 4. rowScoped: true: row-scoped base & extended checks are skipped; only company-wide customer/supplier checks run
    state.allocations.push({ id: 'alloc-missing', invoiceId: 'inv-other-rep', receiptId: 'rc-1' } as any);
    const rowScopedIssues = platformDataIssues(state, { rowScoped: true });
    expect(rowScopedIssues).toEqual([]);
    expect(platformDataIssueChecks(state, { rowScoped: true })).toEqual([
      '订单→客户', '采购合同→供应商', '发票→客户', '供应商票据→供应商', '报价→客户',
    ]);
  });

  it('W72: shows "—" for link issues, avoids claiming 0 checks passed when !state, passes loading to overview tables, and wraps migration actions', async () => {
    bridge.workspace = { ...bridge.workspace, state: null, workspace: null, loading: true };
    await renderPage({ view: 'data-center' });
    const issueCard = [...host.querySelectorAll('.mist-stat')].find(el => el.textContent?.includes('关联问题'));
    expect(issueCard?.textContent).toContain('—');
    expect(issueCard?.textContent).not.toMatch(/关联问题\s*0/);
    expect(host.textContent).not.toContain('已检查 0 类关联，未发现问题');

    bridge.workspace = { ...bridge.workspace, state: null, workspace: null, loading: false };
    await renderPage({ view: 'data-center' });
    expect(host.textContent).toContain('数据尚未读取');
    expect(host.textContent).not.toContain('已检查 0 类关联，未发现问题');

    bridge.workspace = { ...bridge.workspace, state, workspace: { id: 'ws-day1', name: '雾织新公司长名称测试 Limited', revision: 1 }, loading: false };
    await renderPage({ view: 'data-center' });
    const cards = [...host.querySelectorAll('.mist-card')];
    const businessCard = cards.find(c => c.textContent?.includes('业务数据') && c.querySelector('[aria-label="业务数据"]'));
    const integrityCard = cards.find(c => c.textContent?.includes('关联完整性') && c.querySelector('[aria-label="关联完整性"]'));
    expect(businessCard?.querySelector('[data-ai-guide="data-center.export-issues"]')).toBeNull();
    const zeroExportBtn = integrityCard?.querySelector<HTMLButtonElement>('[data-ai-guide="data-center.export-issues"]');
    expect(zeroExportBtn).toBeTruthy();
    expect(zeroExportBtn!.disabled).toBe(true);
    expect(zeroExportBtn!.getAttribute('title')).toBe('当前无关联问题可导出');
    const companyCard = [...host.querySelectorAll('.mist-stat')].find(el => el.textContent?.includes('本公司'));
    const companySpan = companyCard?.querySelector('.mist-stat-v span') as HTMLElement | null;
    expect(companySpan?.style.overflowWrap).toBe('anywhere');

    bridge.workspace = { ...bridge.workspace, state, workspace: { id: 'ws-day1', name: '雾织新公司', revision: 1 }, loading: false };
    await renderPage({ view: 'data-center', section: 'import' });
    const actionWrap = [...host.querySelectorAll('.mist-row')].find(el => el.textContent?.includes('导入客户'));
    expect((actionWrap as HTMLElement | undefined)?.style.flexWrap).toBe('wrap');
  });

  it('W95 S9: hides inaccessible overview source links and disables no-opening switch when receivables or payables are hidden', async () => {
    bridge.denyViews.add('invoices');
    await renderPage({ view: 'data-center' });
    const invoiceRow = [...host.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('发票'));
    expect(invoiceRow).toBeTruthy();
    expect(invoiceRow!.querySelector('button')).toBeNull();
    const ordersRow = [...host.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('订单'));
    expect(ordersRow!.querySelector('button')).not.toBeNull();

    bridge.workspace = {
      ...bridge.workspace,
      workspace: {
        ...bridge.workspace.workspace,
        access: { hidden: [{ key: 'payables' }] },
      },
    };
    await renderPage({ view: 'data-center', section: 'import' });
    const toggle = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(toggle.disabled).toBe(true);
    expect(host.textContent).toContain('应收或应付数据当前不可见');

    // R2: rowScoped or !w.state also disables no-opening switch
    bridge.workspace = {
      ...bridge.workspace,
      workspace: {
        ...bridge.workspace.workspace,
        access: { manageableCustomerIds: ['c-1'] },
      },
    };
    await renderPage({ view: 'data-center', section: 'import' });
    expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true);
    expect(host.textContent).toContain('应收或应付数据当前不可见');

    bridge.workspace = {
      ...bridge.workspace,
      state: null,
      workspace: { id: 'ws-day1', name: '雾织新公司', revision: 1 },
    };
    await renderPage({ view: 'data-center', section: 'import' });
    expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true);
  });

  it('W109: Set/Map indexed scan matches exact semantics including duplicate IDs, domestic vs export CI, QC sources, cancelled purchases, and invoice customer links', () => {
    // Empty state yields zero issues and all 16 checks
    expect(platformDataIssues(state)).toEqual([]);
    expect(platformDataIssueChecks(state)).toHaveLength(16);

    // Matching valid records across all 16 categories yield zero issues
    state.customers.push({ id: 'c-ok', name: 'Ok Customer' } as any);
    state.market.suppliers.push({ id: 'sup-ok', name: 'Ok Supplier' } as any);
    // Duplicate order IDs: first order wins (matches .find() parity for domestic inference)
    state.orders.push(
      { id: 'ord-dup', code: 'SO-DOM', customerId: 'c-ok', tradeScope: 'domestic' } as any,
      { id: 'ord-dup', code: 'SO-EXP', customerId: 'c-ok', tradeScope: 'export' } as any,
    );
    state.orderLines.push({ id: 'line-ok', orderId: 'ord-dup', style: 'ST-OK', name: 'Valid line' } as any);
    state.devs.push(
      { id: 'dev-dup', code: 'DEV-1', name: 'First dev', customerId: 'c-ok' } as any,
      { id: 'dev-dup', code: 'DEV-2', name: 'Second dev', customerId: 'c-missing' } as any,
    );
    state.versions.push({ id: 'ver-ok', devId: 'dev-dup' } as any);
    state.sampleRequests = [{ id: 'sr-ok', code: 'SR-OK', customerId: 'c-ok' } as any];
    state.bankAccounts = [{ id: 'acc-ok', name: 'Main' } as any];
    state.invoices.push(
      { id: 'inv-ord', code: 'INV-ORD', orderId: 'ord-dup', customer: 'Ok', currency: 'USD', amount: 100, open: 100, due: '2026-12-31' } as any,
      { id: 'inv-dev', code: 'INV-DEV', orderId: '', devId: 'dev-dup', customer: 'Ok', currency: 'USD', amount: 50, open: 50, due: '2026-12-31' } as any,
      { id: 'inv-sr', code: 'INV-SR', orderId: '', sampleRequestId: 'sr-ok', customerId: 'c-ok', customer: 'Ok', currency: 'USD', amount: 20, open: 20, due: '2026-12-31' } as any,
    );
    state.receipts.push({ id: 'rc-ok', code: 'RC-OK', accountId: 'acc-ok' } as any);
    state.allocations.push({ id: 'al-ok', invoiceId: 'inv-ord', receiptId: 'rc-ok' } as any);
    state.fulfillment.purchases.push(
      { id: 'po-ok', code: 'PO-OK', orderId: 'ord-dup', state: 'approved', supplierId: 'sup-ok' } as any,
      { id: 'po-cancelled', code: 'PO-CXL', orderId: 'ord-missing', state: 'cancelled', supplierId: 'sup-missing' } as any,
    );
    state.productions.push({ id: 'prod-ok', code: 'PR-OK', orderId: 'ord-dup', sourcePurchaseId: 'po-ok' } as any);
    state.fulfillment.shipments.push(
      { id: 'shp-dom-inferred', code: 'SHP-DOM', state: 'departed', lines: [{ orderId: 'ord-dup' }] } as any,
      { id: 'shp-exp-ci', code: 'SHP-EXP', state: 'departed', tradeScope: 'export' } as any,
      { id: 'shp-draft', code: 'SHP-DRAFT', state: 'planned', tradeScope: 'export' } as any,
    );
    state.fulfillment.documents.push(
      { id: 'doc-ci-ok', shipmentId: 'shp-exp-ci', type: 'CI', status: 'issued', number: 'CI-1', title: 'CI' } as any,
    );
    state.fulfillment.qcTasks = [
      { id: 'qc-ver-ok', code: 'QC-V1', source: { kind: 'version', devId: 'dev-dup', versionId: 'ver-ok' } } as any,
      { id: 'qc-line-ok', code: 'QC-L1', source: { kind: 'order', orderId: 'ord-dup', lineId: 'line-ok', productionId: 'prod-ok' } } as any,
    ] as any;
    expect(platformDataIssues(state)).toEqual([]);

    // Now add targeted broken records for every remaining check
    state.allocations.push({ id: 'al-bad', invoiceId: 'inv-ord', receiptId: 'rc-missing' } as any);
    state.fulfillment.shipments.push({ id: 'shp-exp-draft-ci', code: 'SHP-BAD', state: 'departed', tradeScope: 'export' } as any);
    state.fulfillment.documents.push(
      { id: 'doc-ci-draft', shipmentId: 'shp-exp-draft-ci', type: 'CI', status: 'draft', number: 'CI-DRAFT', title: 'Draft CI' } as any,
      { id: 'doc-orphan', shipmentId: 'shp-missing', type: 'PL', status: 'issued', number: 'PL-404', title: 'Orphan PL' } as any,
    );
    state.productions.push({ id: 'prod-bad-po', code: 'PR-BAD', orderId: 'ord-dup', sourcePurchaseId: 'po-missing' } as any);
    state.orders.push({ id: 'ord-bad-cust', code: 'SO-NO-CUST', customerId: 'c-missing' } as any);
    state.fulfillment.purchases.push({ id: 'po-bad-sup', code: 'PO-BAD-SUP', orderId: 'ord-dup', state: 'approved', supplierId: 'sup-missing' } as any);
    state.invoices.push({ id: 'inv-bad-cust', code: 'INV-BAD-CUST', orderId: 'ord-bad-cust', customer: 'Missing', currency: 'USD', amount: 10, open: 10, due: '2026-12-31' } as any);
    state.fulfillment.qcTasks!.push(
      { id: 'qc-ver-mismatch', code: 'QC-V-BAD', source: { kind: 'version', devId: 'other-dev', versionId: 'ver-ok' } } as any,
      { id: 'qc-line-bad-prod', code: 'QC-L-BAD', source: { kind: 'order', orderId: 'ord-dup', lineId: 'line-ok', productionId: 'prod-missing' } } as any,
    );

    expect(platformDataIssues(state).map(i => i.id)).toEqual([
      'allocation:al-bad',
      'shipment:shp-exp-draft-ci',
      'production-purchase:prod-bad-po',
      'document:doc-orphan',
      'order-customer:ord-bad-cust',
      'purchase-supplier:po-bad-sup',
      'invoice-customer:inv-bad-cust',
      'qc-source:qc-ver-mismatch',
      'qc-source:qc-line-bad-prod',
    ]);
  });

  it('W109: sets minWidth on overview tables, paginates integrity issues at 20/page while exporting ALL issues to CSV, clamps on shrink, and resets page on scope switch', async () => {
    for (let idx = 1; idx <= 25; idx++) {
      const code = `INV-PG-${String(idx).padStart(2, '0')}`;
      state.invoices.push({
        id: `inv-pg-${idx}`, code, orderId: `ord-missing-${idx}`, order: `SO-${idx}`,
        customer: 'Nordic', currency: 'USD', amount: 100, open: 100, due: '2026-12-31',
      } as any);
    }

    const capturedBlobs: Blob[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      if (blob instanceof Blob) capturedBlobs.push(blob);
      return 'blob:mock-csv-all';
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();

    let exportReq: GeneratedExportRequest | undefined;
    const onExport = (event: Event) => {
      event.preventDefault();
      exportReq = (event as CustomEvent<GeneratedExportRequest>).detail;
    };
    document.addEventListener(GENERATED_EXPORT_EVENT, onExport);

    try {
      await renderPage({ view: 'data-center' });

      // Overview table minWidth assertions
      const businessScroll = host.querySelector('[aria-label="业务数据"]')?.closest('.mist-table-scroll') as HTMLElement | null;
      const integrityScroll = host.querySelector('[aria-label="关联完整性"]')?.closest('.mist-table-scroll') as HTMLElement | null;
      const eventsScroll = host.querySelector('[aria-label="最近业务记录"]')?.closest('.mist-table-scroll') as HTMLElement | null;
      expect(businessScroll?.style.getPropertyValue('--mist-table-min')).toBe('400px');
      expect(integrityScroll?.style.getPropertyValue('--mist-table-min')).toBe('480px');
      expect(eventsScroll?.style.getPropertyValue('--mist-table-min')).toBe('560px');

      // StatCard shows total issue count 25
      const issueStat = [...host.querySelectorAll('.mist-stat')].find(el => el.textContent?.includes('关联问题'));
      expect(issueStat?.textContent).toContain('25');

      // First page shows 20 rows (INV-PG-01..20) and pagination outside horizontal scroll
      const integrityTable = host.querySelector('[aria-label="关联完整性"]')!;
      expect(integrityTable.querySelectorAll('[role="row"]').length - 1).toBe(20);
      expect(integrityTable.textContent).toContain('INV-PG-01');
      expect(integrityTable.textContent).toContain('INV-PG-20');
      expect(integrityTable.textContent).not.toContain('INV-PG-21');
      const pager = host.querySelector('.mist-tfoot-pg');
      expect(pager).not.toBeNull();
      expect(pager!.closest('.mist-table-scroll')).toBeNull();
      expect(pager!.textContent).toContain('1 / 2');
      expect(host.querySelector('.mist-tfoot')?.textContent).toContain('共 25 条');

      // Navigate to page 2 -> shows remaining 5 rows (INV-PG-21..25)
      const nextBtn = host.querySelector<HTMLButtonElement>('button[aria-label="下一页"]')!;
      await act(async () => nextBtn.click());
      expect(host.querySelector('.mist-tfoot-pg')?.textContent).toContain('2 / 2');
      expect(integrityTable.querySelectorAll('[role="row"]').length - 1).toBe(5);
      expect(integrityTable.textContent).toContain('INV-PG-21');
      expect(integrityTable.textContent).toContain('INV-PG-25');
      expect(integrityTable.textContent).not.toContain('INV-PG-01');

      // Exporting CSV while on page 2 MUST still export ALL 25 issues
      const exportBtn = host.querySelector<HTMLButtonElement>('[data-ai-guide="data-center.export-issues"]')!;
      await act(async () => exportBtn.click());
      expect(exportReq).toBeTruthy();
      expect(exportReq!.rowCount).toBe(25);
      await exportReq!.run();
      const csvText = await capturedBlobs[0].text();
      expect(csvText).toContain('INV-PG-01');
      expect(csvText).toContain('INV-PG-20');
      expect(csvText).toContain('INV-PG-21');
      expect(csvText).toContain('INV-PG-25');

      // Scope switch (workspace.id changes) resets back to page 1
      bridge.workspace = {
        ...bridge.workspace,
        workspace: { ...bridge.workspace.workspace, id: 'ws-day2' },
      };
      await renderPage({ view: 'data-center' });
      expect(host.querySelector('.mist-tfoot-pg')?.textContent).toContain('1 / 2');
      expect(host.querySelector('[aria-label="关联完整性"]')?.textContent).toContain('INV-PG-01');

      // Go to page 2 again, then shrink data to 18 issues -> page clamps to 1 and pager hides
      await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="下一页"]')!.click());
      expect(host.querySelector('.mist-tfoot-pg')?.textContent).toContain('2 / 2');
      const shrunkState = { ...state, invoices: state.invoices.slice(0, 18) };
      bridge.workspace = { ...bridge.workspace, state: shrunkState };
      await renderPage({ view: 'data-center' });
      expect(host.querySelector('.mist-tfoot-pg')).toBeNull();
      const shrunkTable = host.querySelector('[aria-label="关联完整性"]')!;
      expect(shrunkTable.querySelectorAll('[role="row"]').length - 1).toBe(18);
      expect(shrunkTable.textContent).toContain('INV-PG-01');
      expect(shrunkTable.textContent).toContain('INV-PG-18');

      // Cross-check en-US localization of pagination footer: zero Chinese characters
      await ensureEnglishCatalogue();
      const enState = { ...state, invoices: state.invoices.slice(0, 25) };
      bridge.workspace = { ...bridge.workspace, state: enState };
      act(() => setInterfaceLanguage('en-US'));
      try {
        await renderPage({ view: 'data-center' });
        const enFoot = host.querySelector('.mist-tfoot')?.textContent ?? '';
        expect(enFoot).toContain('Total 25 items');
        expect(/[\u4e00-\u9fff]/.test(enFoot)).toBe(false);
      } finally {
        act(() => setInterfaceLanguage('zh-CN'));
      }
    } finally {
      document.removeEventListener(GENERATED_EXPORT_EVENT, onExport);
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it('W109: cross-checks indexed shipment and invoice-customer resolution against shared helpers (mixed scope, empty lines, missing order)', () => {
    state.customers.push({ id: 'c-valid', name: 'Valid' } as any);
    state.orders.push(
      { id: 'ord-dom', code: 'SO-DOM', customerId: 'c-valid', tradeScope: 'domestic' } as any,
      { id: 'ord-exp', code: 'SO-EXP', customerId: 'c-valid', tradeScope: 'export' } as any,
    );
    state.devs.push({ id: 'dev-no-cust', code: 'DEV-NC', name: 'NoCust', customerId: '' } as any);

    const mixedShipment = { id: 'shp-mixed', code: 'SHP-MIX', state: 'departed', lines: [{ orderId: 'ord-dom' }, { orderId: 'ord-exp' }] } as any;
    const emptyLinesShipment = { id: 'shp-empty', code: 'SHP-EMPTY', state: 'departed', lines: [] } as any;
    const missingOrderShipment = { id: 'shp-miss', code: 'SHP-MISS', state: 'departed', lines: [{ orderId: 'ord-missing' }] } as any;
    const domOnlyShipment = { id: 'shp-dom-ok', code: 'SHP-DOM-OK', state: 'departed', lines: [{ orderId: 'ord-dom' }] } as any;
    state.fulfillment.shipments.push(mixedShipment, emptyLinesShipment, missingOrderShipment, domOnlyShipment);

    expect(isDomesticShipment(state, mixedShipment)).toBe(false);
    expect(isDomesticShipment(state, emptyLinesShipment)).toBe(false);
    expect(isDomesticShipment(state, missingOrderShipment)).toBe(false);
    expect(isDomesticShipment(state, domOnlyShipment)).toBe(true);

    const invMissingCust = { id: 'inv-mc', code: 'INV-MC', orderId: 'ord-dom', customerId: 'c-gone', customer: 'Gone', currency: 'USD', amount: 10, open: 10, due: '2026-12-31' } as any;
    const invDevNoCust = { id: 'inv-dnc', code: 'INV-DNC', orderId: '', devId: 'dev-no-cust', customer: 'None', currency: 'USD', amount: 10, open: 10, due: '2026-12-31' } as any;
    const invOrdMissing = { id: 'inv-om', code: 'INV-OM', orderId: 'ord-missing', customer: 'None', currency: 'USD', amount: 10, open: 10, due: '2026-12-31' } as any;
    state.invoices.push(invMissingCust, invDevNoCust, invOrdMissing);

    expect(mistInvoiceCustomerId(state, invMissingCust)).toBe('c-gone');
    expect(mistInvoiceCustomerId(state, invDevNoCust)).toBeUndefined();
    expect(mistInvoiceCustomerId(state, invOrdMissing)).toBeUndefined();

    expect(platformDataIssues(state).map(i => i.id)).toEqual([
      'invoice:inv-om',
      'shipment:shp-mixed',
      'shipment:shp-empty',
      'shipment:shp-miss',
      'invoice-customer:inv-mc',
    ]);
  });

  it('W126 S4: detects dangling receipt accountId, respects bankAccounts RBAC & rowScoped, includes receipts/payable payments in hasOpeningLedger, shows visible-scope pill, and checks payable bills and quotations', async () => {
    // 1. Dangling receipt bankAccountId when bankAccounts exist and when empty
    state.receipts.push(
      { id: 'rc-dangling', code: 'RC-BAD', accountId: 'acc-gone' } as any,
      { id: 'rc-empty-acc', code: 'RC-EMPTY', accountId: '' } as any,
    );
    state.bankAccounts = [];
    expect(platformDataIssues(state)).toEqual([
      { id: 'receipt-account:rc-dangling', kind: '到账流水', code: 'RC-BAD', detail: '关联银行账户不可见或不存在' },
    ]);

    state.bankAccounts = [{ id: 'acc-live', name: 'Live' } as any];
    state.receipts.push({ id: 'rc-ok', code: 'RC-OK', accountId: 'acc-live' } as any);
    expect(platformDataIssues(state).map(i => i.id)).toEqual([
      'receipt-account:rc-dangling',
      'receipt:rc-empty-acc',
    ]);

    // Without bankAccounts read permission or under rowScoped, no receipt bank account false alarms
    expect(platformDataIssues(state, { hidden: ['bankAccounts'] })).toEqual([]);
    expect(platformDataIssues(state, { rowScoped: true })).toEqual([]);

    // 2. New integrity checks: payable bills -> supplier/purchase, quotations -> customer
    state.customers.push({ id: 'c-1', name: 'Cust 1' } as any);
    state.market.suppliers.push({ id: 'sup-1', name: 'Sup 1' } as any);
    state.orders.push({ id: 'ord-1', code: 'SO-1', customerId: 'c-1', tradeScope: 'domestic' } as any);
    state.fulfillment.purchases.push({ id: 'po-1', code: 'PO-1', orderId: 'ord-1', state: 'approved', supplierId: 'sup-1' } as any);
    state.payables = {
      bills: [
        { id: 'ap-ok-opening', code: 'AP-OPEN', supplierId: 'sup-1', state: 'open', opening: { originalAmount: 100 }, lines: [] },
        { id: 'ap-ok-expense', code: 'AP-EXP', supplierId: 'sup-1', state: 'open', expenseId: 'exp-1', lines: [] },
        { id: 'ap-ok-po', code: 'AP-PO', supplierId: 'sup-1', state: 'open', lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-1', kind: 'finished', amount: 100 }] },
        { id: 'ap-void-bad', code: 'AP-VOID', supplierId: 'sup-gone', state: 'void', lines: [{ purchaseId: 'po-gone', purchaseCode: 'PO-404', kind: 'finished', amount: 100 }] },
        { id: 'ap-bad-sup', code: 'AP-BAD-SUP', supplierId: 'sup-gone', state: 'open', lines: [] },
        { id: 'ap-bad-po', code: 'AP-BAD-PO', supplierId: 'sup-1', state: 'open', lines: [{ purchaseId: 'po-gone', purchaseCode: 'PO-404', kind: 'finished', amount: 100 }, { purchaseId: 'po-gone-2', purchaseCode: 'PO-405', kind: 'finished', amount: 50 }] },
      ],
      payments: [],
      allocations: [],
    } as any;
    state.market.quotations.push(
      { id: 'qt-ok', code: 'QT-1', customerId: 'c-1', status: 'Draft' } as any,
      { id: 'qt-void', code: 'QT-VOID', customerId: 'c-gone', status: 'Voided' } as any,
      { id: 'qt-bad', code: 'QT-BAD', customerId: 'c-gone', status: 'Sent' } as any,
    );

    const newCheckIssues = platformDataIssues(state, { hidden: ['bankAccounts'] });
    expect(newCheckIssues).toEqual([
      { id: 'bill-supplier:ap-bad-sup', kind: '供应商票据', code: 'AP-BAD-SUP', detail: '关联供应商不可见或不存在' },
      { id: 'bill-purchase:ap-bad-po', kind: '供应商票据', code: 'AP-BAD-PO', detail: '关联采购合同不可见或不存在' },
      { id: 'quotation-customer:qt-bad', kind: '报价', code: 'QT-BAD', detail: '关联客户不可见或不存在' },
    ]);

    // Hidden payables/quotations/suppliers/relations/procurement suppress corresponding checks cleanly
    expect(platformDataIssues(state, { hidden: ['bankAccounts', 'payables', 'quotations'] })).toEqual([]);
    expect(platformDataIssues(state, { hidden: ['bankAccounts', 'suppliers', 'procurement', 'relations'] })).toEqual([]);

    // Under rowScoped: purchase check skipped, shared supplier/customer checks still run
    expect(platformDataIssues(state, { rowScoped: true }).map(i => i.id)).toEqual([
      'bill-supplier:ap-bad-sup',
      'quotation-customer:qt-bad',
    ]);

    // 3. rowScoped UI pill on 业务数据 card
    bridge.workspace = {
      ...bridge.workspace,
      state,
      workspace: { id: 'ws-day1', name: '雾织新公司', revision: 1 },
    };
    await renderPage({ view: 'data-center' });
    const fullBusinessCard = [...host.querySelectorAll('.mist-card')].find(c => c.querySelector('[aria-label="业务数据"]'));
    expect(fullBusinessCard?.textContent).not.toContain('仅当前可见范围');

    bridge.workspace = {
      ...bridge.workspace,
      workspace: { id: 'ws-day1', name: '雾织新公司', revision: 1, access: { manageableCustomerIds: ['c-1'], hidden: [] } },
    };
    await renderPage({ view: 'data-center' });
    const scopedBusinessCard = [...host.querySelectorAll('.mist-card')].find(c => c.querySelector('[aria-label="业务数据"]'));
    expect(scopedBusinessCard?.textContent).toContain('仅当前可见范围');

    // 4. hasOpeningLedger includes state.receipts and state.payables.payments
    let n = 0;
    const ctx: MistContext = { id: () => `w126-${++n}`, actorName: '张岚', now: '2026-12-12T04:00:00.000Z' };
    const receiptOnlyState = createMistState(ctx, 'empty');
    receiptOnlyState.receipts.push({ id: 'rc-ledger', code: 'RC-L', accountId: '' } as any);
    bridge.workspace = {
      ...bridge.workspace,
      state: receiptOnlyState,
      workspace: { id: 'ws-day1', name: '雾织新公司', revision: 1 },
    };
    await renderPage({ view: 'data-center', section: 'import' });
    expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true);
    expect(host.textContent).toContain('已有账款记录');

    const supplierPayOnlyState = createMistState(ctx, 'empty');
    supplierPayOnlyState.payables = { bills: [], payments: [{ id: 'sp-1', code: 'SP-1' }], allocations: [] } as any;
    bridge.workspace = {
      ...bridge.workspace,
      state: supplierPayOnlyState,
      workspace: { id: 'ws-day1', name: '雾织新公司', revision: 1 },
    };
    await renderPage({ view: 'data-center', section: 'import' });
    expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true);
    expect(host.textContent).toContain('已有账款记录');

    // hidden: ['receipts'] disables no-opening switch when ledger looks empty
    const emptyLedgerState = createMistState(ctx, 'empty');
    bridge.workspace = {
      ...bridge.workspace,
      state: emptyLedgerState,
      workspace: { id: 'ws-day1', name: '雾织新公司', revision: 1, access: { hidden: [{ key: 'receipts' }] } },
    };
    await renderPage({ view: 'data-center', section: 'import' });
    expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true);
    expect(host.textContent).toContain('应收或应付数据当前不可见');
  });

  it('W5-C: uses 3-column StatGrid on overview to eliminate trailing empty column at 1440px', async () => {
    bridge.workspace = {
      ...bridge.workspace,
      state,
      workspace: { id: 'ws-day1', name: '雾织新公司', revision: 1 },
      loading: false,
    };
    await renderPage({ view: 'data-center' });
    const statsGrid = host.querySelector('.mist-stats') as HTMLElement;
    expect(statsGrid).not.toBeNull();
    expect(statsGrid.style.getPropertyValue('--mist-stat-cols')).toBe('3');
  });

  it('W8 RT P1-1: reads/writes server onboarding.noOpeningBalance via settings.update and denies non-admin finance', async () => {
    // 1) Reads server onboarding.noOpeningBalance=true even when localStorage is empty (cross-device / other admin)
    state.settings = { ...state.settings, onboarding: { noOpeningBalance: true } };
    await renderPage({ view: 'data-center', section: 'import' });
    const switchEl = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(switchEl.checked).toBe(true);
    expect(host.textContent).toContain('已确认无旧账');

    // 2) Toggling OFF calls settings.update({ onboarding: { noOpeningBalance: false } })
    await act(async () => {
      switchEl.click();
    });
    expect(bridge.workspace.run).toHaveBeenCalledWith(
      { type: 'settings.update', payload: { onboarding: { noOpeningBalance: false } } },
      { expectedRevision: 1 },
    );

    // 3) Server error does NOT overwrite localStorage
    localStorage.clear();
    state.settings = { ...state.settings, onboarding: { noOpeningBalance: false } };
    bridge.workspace.run.mockRejectedValueOnce(new Error('仅公司管理员可修改'));
    await renderPage({ view: 'data-center', section: 'import' });
    await act(async () => {
      host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    });
    expect(readNoOpeningBalanceConfirmed('ws-day1', 'admin-1')).toBe(false);

    // 4) Non-admin finance with only invoices:write cannot toggle settings.update
    bridge.permissions = new Set(['invoices:write', 'orders:read']);
    await renderPage({ view: 'data-center', section: 'import' });
    expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true);
    expect(host.textContent).toContain('需要公司管理员权限');
  });
});
