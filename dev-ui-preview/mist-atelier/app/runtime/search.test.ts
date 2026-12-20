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
    const ordersOnly = workspaceSearchRecords(state, view => view === 'orders');
    expect(rankSearchRecords(ordersOnly, 'CUST-NH01')).toEqual([]);
    expect(rankSearchRecords(ordersOnly, 'PO-998877').map(r => r.id)).toEqual(['o1']);

    const procurementOnly = workspaceSearchRecords(state, view => view === 'procurement');
    expect(rankSearchRecords(procurementOnly, 'SO-26-088')).toEqual([]);
    expect(rankSearchRecords(procurementOnly, 'GRP-26-005').map(r => r.id)).toEqual(['po1']);

    // Direct moduleSearchRecords call must fail-closed by canAccessView inside add()
    expect(moduleSearchRecords(state, () => false)).toEqual([]);
    expect(moduleSearchRecords(state, view => view === 'products').map(r => r.id)).toEqual(['p1']);

    // Without crm view permission, products/shipments/invoices must not leak customerCodes/customer/consignee
    const productsOnly = moduleSearchRecords(state, view => view === 'products');
    expect(rankSearchRecords(productsOnly, 'NH-MAT-77')).toEqual([]);
    expect(rankSearchRecords(productsOnly, 'SKU-FAB-320').map(r => r.id)).toEqual(['p1']);

    const shipmentsOnly = moduleSearchRecords(state, view => view === 'shipments');
    expect(shipmentsOnly[0].hint).toBe('');
    expect(rankSearchRecords(shipmentsOnly, 'Nordic House')).toEqual([]);
    expect(rankSearchRecords(shipmentsOnly, 'Nordic Warehouse')).toEqual([]);
    expect(rankSearchRecords(shipmentsOnly, 'COSCO-BK-7788').map(r => r.id)).toEqual(['sh1']);

    const invoicesOnly = moduleSearchRecords(state, view => view === 'invoices');
    expect(invoicesOnly[0].hint).toBe('');
    expect(rankSearchRecords(invoicesOnly, 'Nordic House')).toEqual([]);
    expect(rankSearchRecords(invoicesOnly, 'CI-EXT-202609').map(r => r.id)).toEqual(['inv1']);
  });

  it('matches translated group names in en-US while keeping Chinese group names searchable', async () => {
    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
      const rows = [rec('SO-1002', 'Panda', 'AW26', '订单'), rec('CUST-1', 'Panda', '', '客户')];
      expect(rankSearchRecords(rows, 'Orders').map(r => r.label)).toEqual(['SO-1002']);
      expect(rankSearchRecords(rows, 'Customer').map(r => r.label)).toEqual(['CUST-1']);
      expect(rankSearchRecords(rows, '订单').map(r => r.label)).toEqual(['SO-1002']);
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});
