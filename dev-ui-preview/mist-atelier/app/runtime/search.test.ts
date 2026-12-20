import { describe, expect, it } from 'vitest';
import { createMistState, type MistContext } from '../../../../server/src/shared/mistWorkspace';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { moduleSearchRecords, rankSearchRecords, workspaceSearchRecords, type MistSearchRecord } from './search';

const rec = (label: string, hint = '', keywords = '', group = '订单'): MistSearchRecord => ({ view: 'orders/detail', id: label, group, label, hint, keywords });
describe('统一搜索', () => {
  it('requires every space-separated token and ranks name matches first', () => {
    const rows = [rec('SO-1002', 'Panda', 'AW26'), rec('Panda 外套', 'C-9'), rec('PANDA', 'C-1'), rec('其他', '', 'panda')];
    expect(rankSearchRecords(rows, 'panda').map(r => r.label)).toEqual(['PANDA', 'Panda 外套', 'SO-1002', '其他']);
    expect(rankSearchRecords(rows, 'panda aw26').map(r => r.label)).toEqual(['SO-1002']);
    expect(rankSearchRecords(rows, '   ')).toEqual([]);
  });
  it('only returns records from pages the account can enter', () => {
    let i = 0; const context = { id: () => `id-${++i}`, now: '2026-10-15T00:00:00Z', actorName: 'A', actorId: 'a' } as unknown as MistContext;
    const state = createMistState(context, 'empty');
    state.customers = [{ id: 'c1', name: '实际客户', code: 'C1' } as any];
    state.orders = [{ id: 'o1', code: 'SO-1', customer: '实际客户' } as any];
    const all = workspaceSearchRecords(state, () => true), limited = workspaceSearchRecords(state, view => view !== 'crm');
    expect(all.map(r => r.group)).toEqual(['订单', '客户']);
    expect(all.find(r => r.group === '客户')?.target).toEqual({ customerId: 'c1' });
    expect(limited.map(r => r.group)).toEqual(['订单']);
  });

  it('indexes high-frequency foreign-trade fields across orders, products, suppliers, procurement, shipments, and invoices while respecting view permissions', () => {
    let i = 0;
    const context = { id: () => `id-${++i}`, now: '2026-10-15T00:00:00Z', actorName: 'A', actorId: 'a' } as unknown as MistContext;
    const state = createMistState(context, 'empty');
    state.customers = [{ id: 'c1', name: 'Nordic House', code: 'CUST-NH01', country: 'Sweden', city: 'Stockholm', owner: '顾言' } as any];
    state.orders = [{
      id: 'o1', code: 'SO-26-088', customerId: 'c1', customer: 'Nordic House', season: 'AW26', owner: '顾言',
      governance: { contract: { poNumber: 'PO-998877' } },
    } as any];
    state.orderLines = [{
      id: 'l1', orderId: 'o1', style: 'ST-WOOL-09', name: '双面羊绒大衣', nameEn: 'Double-face Cashmere Coat',
    } as any];
    state.market.products = [{
      id: 'p1', name: '精纺羊毛呢', sku: 'SKU-FAB-320', nameEn: 'Worsted Wool', composition: '100% Merino',
      color: 'Camel', season: 'AW26', customerCodes: [{ customerId: 'c1', code: 'NH-MAT-77' }],
    } as any];
    state.market.suppliers = [{
      id: 'sup1', name: '华东毛纺厂', code: 'SUP-01', type: '织造', country: '中国', capabilities: '双面呢精纺 粗纺',
    } as any];
    state.fulfillment.purchases = [{
      id: 'po1', code: 'CG-26-011', groupCode: 'GRP-26-005', orderId: 'o1', supplier: '华东毛纺厂',
    } as any];
    state.fulfillment.shipments = [{
      id: 'sh1', code: 'SHP-26-009', customer: 'Nordic House', booking: 'COSCO-BK-7788',
      consignee: 'Nordic Warehouse AB', portOfLoading: 'Shanghai', portOfDischarge: 'Gothenburg',
    } as any];
    state.invoices = [{
      id: 'inv1', code: 'INV-26-003', customer: 'Nordic House', externalRef: 'CI-EXT-202609',
    } as any];

    const records = workspaceSearchRecords(state, () => true);
    expect(rankSearchRecords(records, 'PO-998877').map(r => r.id)).toEqual(['o1']);
    expect(rankSearchRecords(records, 'ST-WOOL-09').map(r => r.id)).toEqual(['o1']);
    expect(rankSearchRecords(records, '双面羊绒大衣').map(r => r.id)).toEqual(['o1']);
    expect(rankSearchRecords(records, 'Cashmere Coat').map(r => r.id)).toEqual(['o1']);
    expect(rankSearchRecords(records, 'CUST-NH01').map(r => r.id)).toContain('o1');

    expect(rankSearchRecords(records, 'SKU-FAB-320').map(r => r.id)).toEqual(['p1']);
    expect(rankSearchRecords(records, 'Merino Camel AW26').map(r => r.id)).toEqual(['p1']);
    expect(rankSearchRecords(records, 'NH-MAT-77').map(r => r.id)).toEqual(['p1']);

    expect(rankSearchRecords(records, '织造 双面呢精纺 中国').map(r => r.id)).toEqual(['sup1']);

    expect(rankSearchRecords(records, 'GRP-26-005').map(r => r.id)).toEqual(['po1']);
    expect(rankSearchRecords(records, 'SO-26-088').map(r => r.id)).toContain('po1');

    expect(rankSearchRecords(records, 'COSCO-BK-7788').map(r => r.id)).toEqual(['sh1']);
    expect(rankSearchRecords(records, 'Nordic Warehouse Shanghai Gothenburg').map(r => r.id)).toEqual(['sh1']);

    expect(rankSearchRecords(records, 'CI-EXT-202609').map(r => r.id)).toEqual(['inv1']);

    // Permission boundary: no crm view => order keywords must not leak customer code; no orders view => procurement must not leak order code
    state.devs = [{ id: 'd1', name: '双面呢开发案', code: 'DEV-01', style: 'ST-DEV-01', customer: 'Nordic House', currentVersionId: '' } as any];
    state.drafts = [{ id: 'dr1', values: { name: '', style: 'ST-DR-01', customer: 'Nordic House' } } as any];

    const ordersOnly = workspaceSearchRecords(state, view => view === 'orders');
    expect(ordersOnly[0].hint).toBe('');
    expect(rankSearchRecords(ordersOnly, 'CUST-NH01')).toEqual([]);
    expect(rankSearchRecords(ordersOnly, 'Nordic House')).toEqual([]);
    expect(rankSearchRecords(ordersOnly, 'PO-998877').map(r => r.id)).toEqual(['o1']);

    const devAndDraftOnly = workspaceSearchRecords(state, view => view === 'development', { canCreateDevelopment: true });
    expect(rankSearchRecords(devAndDraftOnly, 'Nordic House')).toEqual([]);
    expect(rankSearchRecords(devAndDraftOnly, 'DEV-01').map(r => r.id)).toEqual(['d1']);
    expect(rankSearchRecords(devAndDraftOnly, 'ST-DR-01').map(r => r.id)).toEqual(['dr1']);

    const procurementOnly = workspaceSearchRecords(state, view => view === 'procurement');
    expect(rankSearchRecords(procurementOnly, 'SO-26-088')).toEqual([]);
    expect(rankSearchRecords(procurementOnly, 'GRP-26-005').map(r => r.id)).toEqual(['po1']);

    // Direct moduleSearchRecords call must fail-closed for missing/non-function canAccessView and filter inside add()
    expect(moduleSearchRecords(state, undefined as any)).toEqual([]);
    expect(moduleSearchRecords(state, null as any)).toEqual([]);
    expect(moduleSearchRecords(state, (() => false))).toEqual([]);
    expect(moduleSearchRecords(state, view => view === 'products').map(r => r.id)).toEqual(['p1']);
    expect(workspaceSearchRecords(state, undefined as any)).toEqual([]);

    // End-to-end workspaceSearchRecords without relations/crm: products, shipments, invoices must not leak customerCodes/customer/consignee
    const productsOnly = workspaceSearchRecords(state, view => view === 'products');
    expect(rankSearchRecords(productsOnly, 'NH-MAT-77')).toEqual([]);
    expect(rankSearchRecords(productsOnly, 'SKU-FAB-320').map(r => r.id)).toEqual(['p1']);

    const shipmentsOnly = workspaceSearchRecords(state, view => view === 'shipments');
    expect(shipmentsOnly[0].hint).toBe('');
    expect(rankSearchRecords(shipmentsOnly, 'Nordic House')).toEqual([]);
    expect(rankSearchRecords(shipmentsOnly, 'Nordic Warehouse')).toEqual([]);
    expect(rankSearchRecords(shipmentsOnly, 'COSCO-BK-7788').map(r => r.id)).toEqual(['sh1']);

    const invoicesOnly = workspaceSearchRecords(state, view => view === 'invoices');
    expect(invoicesOnly[0].hint).toBe('');
    expect(rankSearchRecords(invoicesOnly, 'Nordic House')).toEqual([]);
    expect(rankSearchRecords(invoicesOnly, 'CI-EXT-202609').map(r => r.id)).toEqual(['inv1']);

    // Built-in QC holds relations:read without crm:read (access.ts:48, rolePermissionMatrix.ts:730):
    // no dead-link crm group, while customer context stays aligned with backend projection.
    const qcViews = new Set(['relations', 'orders', 'products', 'shipments']);
    const qcRecords = workspaceSearchRecords(state, view => qcViews.has(view));
    expect(qcRecords.some(r => r.group === '客户')).toBe(false);
    expect(qcRecords.find(r => r.id === 'o1')?.hint).toBe('Nordic House');
    expect(rankSearchRecords(qcRecords, 'CUST-NH01').map(r => r.id)).toContain('o1');
    expect(rankSearchRecords(qcRecords, 'NH-MAT-77').map(r => r.id)).toEqual(['p1']);
    expect(rankSearchRecords(qcRecords, 'Nordic Warehouse').map(r => r.id)).toEqual(['sh1']);
  });

  it('translates unnamed draft label and matches translated group tokens at word boundaries in en-US', async () => {
    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
      let i = 0;
      const context = { id: () => `id-${++i}`, now: '2026-10-15T00:00:00Z', actorName: 'A', actorId: 'a' } as unknown as MistContext;
      const state = createMistState(context, 'empty');
      state.drafts = [{ id: 'dr-unnamed', values: { name: '', style: 'ST-U', customer: '' } } as any];
      const records = workspaceSearchRecords(state, view => view === 'development', { canCreateDevelopment: true });
      expect(records[0].label).toBe('Untitled development');

      const rows = [
        rec('SO-1002', 'Panda', 'AW26', '订单'),
        rec('CUST-1', 'Panda', '', '客户'),
        rec('REL-1', 'Logistics', '', '关系档案'),
        rec('SHP-1', 'Port', '', '出运'),
      ];
      expect(rankSearchRecords(rows, 'Orders').map(r => r.label)).toEqual(['SO-1002']);
      expect(rankSearchRecords(rows, 'order').map(r => r.label)).toEqual(['SO-1002']);
      expect(rankSearchRecords(rows, 'Customer').map(r => r.label)).toEqual(['CUST-1']);
      expect(rankSearchRecords(rows, 'ship').map(r => r.label)).toEqual(['SHP-1']);
      expect(rankSearchRecords(rows, 'rel').map(r => r.label)).toEqual(['REL-1']);
      expect(rankSearchRecords(rows, '订单').map(r => r.label)).toEqual(['SO-1002']);
      expect(rankSearchRecords(rows, '关系').map(r => r.label)).toEqual(['REL-1']);
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});
