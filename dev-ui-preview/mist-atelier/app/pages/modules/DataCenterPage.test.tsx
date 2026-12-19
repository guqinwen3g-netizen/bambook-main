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

  it('W32 W31-NEW-4 & 5: translates all 13 overview integrity checks in en-US and keeps step numbers nowrap', async () => {
    await ensureEnglishCatalogue();
    act(() => setInterfaceLanguage('en-US'));
    try {
      await renderPage({ view: 'data-center' });
      const emptyTexts = [...host.querySelectorAll('.mist-empty')].map(el => el.textContent ?? '');
      const integrityEmpty = emptyTexts.find(t => t.includes('Checked 13 link categories')) ?? '';
      expect(integrityEmpty).toContain('Order line → Order, Invoice → Order, Reconciliation → Invoice / Receipt');
      expect(integrityEmpty).toContain('QC task → Source record');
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

    // 1. Full company-wide scope: all 13 checks run and every broken link is reported (0 regression)
    expect(platformDataIssueChecks(state)).toEqual([
      '订单条目→订单', '发票→订单', '核销明细→发票/到账', '采购合同→订单', '出运→CI', '到账流水→公司账户',
      '生产→订单', '生产→采购合同', '单据→出运', '订单→客户', '采购合同→供应商', '发票→客户', '质检任务→来源对象',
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
    ]);

    // 3. UI rendering with hidden orders + customs + bankAccounts shows 0 issues and exact executed check count
    bridge.workspace.workspace = {
      ...bridge.workspace.workspace,
      access: {
        hidden: [{ key: 'orders' }, { key: 'customs' }, { key: 'bankAccounts' }],
      },
    };
    await renderPage({ view: 'data-center' });
    expect(host.textContent).toContain('已检查 4 类关联，未发现问题');
    expect(host.textContent).not.toContain('订单条目→订单');
    expect(host.textContent).not.toContain('出运→CI');
    expect(host.textContent).not.toContain('关联订单不可见或不存在');
    expect(host.textContent).not.toContain('已离港但没有有效的 CI');

    // 4. rowScoped: true: row-scoped base & extended checks are skipped; only company-wide customer/supplier checks run
    state.allocations.push({ id: 'alloc-missing', invoiceId: 'inv-other-rep', receiptId: 'rc-1' } as any);
    const rowScopedIssues = platformDataIssues(state, { rowScoped: true });
    expect(rowScopedIssues).toEqual([]);
    expect(platformDataIssueChecks(state, { rowScoped: true })).toEqual([
      '订单→客户', '采购合同→供应商', '发票→客户',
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
});
