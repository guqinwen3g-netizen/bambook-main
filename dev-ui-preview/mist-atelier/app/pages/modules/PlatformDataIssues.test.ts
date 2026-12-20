import { describe, expect, it } from 'vitest';
import { platformDataIssueChecks, platformDataIssues } from './PlatformPages';

const base = () => ({
  orders: [{ id: 'o1', code: 'SO-1', customerId: 'c1' }], orderLines: [{ id: 'l1', orderId: 'o1', style: 'A', name: 'A' }],
  invoices: [{ id: 'i1', code: 'CI-1', orderId: 'o1' }], receipts: [{ id: 'r1', code: 'RC-1' }] as Array<{ id: string; code: string; accountId?: string }>,
  allocations: [{ id: 'a1', invoiceId: 'i1', receiptId: 'r1' }], bankAccounts: [] as unknown[],
  customers: [{ id: 'c1' }], devs: [], versions: [], productions: [] as any[],
  market: { suppliers: [{ id: 'sup1' }] },
  fulfillment: { purchases: [{ id: 'p1', code: 'PO-1', orderId: 'o1', state: 'approved', supplierId: 'sup1' }], shipments: [{ id: 's1', code: 'SHP-1', state: 'departed' }], documents: [{ id: 'd1', shipmentId: 's1', type: 'CI', status: 'issued', number: 'CI-1', title: 'CI' }], qcTasks: [] as any[] },
}) as any;

describe('data center integrity checks', () => {
  it('reports nothing on a consistent set', () => expect(platformDataIssues(base())).toEqual([]));

  it('flags each broken relation once, with the object kind and code', () => {
    const s = base();
    s.orderLines.push({ id: 'l2', orderId: 'gone', style: 'B', name: 'B' });
    s.invoices.push({ id: 'i2', code: 'CI-2', orderId: 'gone' });
    s.allocations.push({ id: 'a2', invoiceId: 'missing', receiptId: 'r1' });
    s.fulfillment.purchases.push({ id: 'p2', code: 'PO-2', orderId: 'gone', state: 'approved', supplierId: 'sup1' }, { id: 'p3', code: 'PO-3', orderId: 'gone', state: 'cancelled', supplierId: 'sup1' });
    s.fulfillment.shipments.push({ id: 's2', code: 'SHP-2', state: 'departed' }, { id: 's3', code: 'SHP-3', state: 'ready' });
    s.bankAccounts = [{ id: 'acc' }];
    s.receipts[0].accountId = 'acc';
    s.receipts.push({ id: 'r2', code: 'RC-2' });
    expect(platformDataIssues(s).map(i => `${i.kind}:${i.code}`)).toEqual(['订单条目:B', '发票:CI-2', '核销明细:a2', '采购合同:PO-2', '出运:SHP-2', '到账流水:RC-2']);
  });

  it('only checks unassigned receipt accounts once the company has registered bank accounts, and flags bound dangling accounts even when bankAccounts is empty', () => {
    const s = base(); s.receipts.push({ id: 'r2', code: 'RC-2' });
    expect(platformDataIssues(s)).toEqual([]);
    s.receipts.push({ id: 'r3', code: 'RC-3', accountId: 'missing-acc' });
    expect(platformDataIssues(s).map(i => i.id)).toEqual(['receipt-account:r3']);
  });

  it('flags the remaining foreign keys: production, document, customer, supplier and QC source', () => {
    const s = base();
    s.productions = [{ id: 'j1', code: 'FUL-1', orderId: 'gone', sourcePurchaseId: 'gone-po' }, { id: 'j2', code: 'FUL-2', orderId: 'o1' }];
    s.fulfillment.documents.push({ id: 'd2', shipmentId: 'gone-shipment', type: 'PL', status: 'draft', number: 'PL-2', title: '装箱单' });
    s.orders.push({ id: 'o2', code: 'SO-2', customerId: 'gone-customer' }, { id: 'o3', code: 'SO-3', customerId: '' });
    s.fulfillment.purchases.push({ id: 'p4', code: 'PO-4', orderId: 'o1', state: 'approved', supplierId: 'gone-supplier' });
    s.invoices.push({ id: 'i3', code: 'CI-3', orderId: 'o1', customerId: 'gone-customer' });
    s.fulfillment.qcTasks = [
      { id: 'q1', code: 'QC-1', source: { kind: 'orderLine', orderId: 'gone', lineId: 'l1' } },
      { id: 'q2', code: 'QC-2', source: { kind: 'version', devId: 'gone-dev', versionId: 'v1' } },
      { id: 'q3', code: 'QC-3', source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1', productionId: 'gone-job' } },
      { id: 'q4', code: 'QC-4', source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1' } },
    ];
    expect(platformDataIssues(s).map(i => `${i.kind}:${i.code}`)).toEqual(['生产:FUL-1', '生产:FUL-1', '单据:PL-2', '订单:SO-2', '采购合同:PO-4', '发票:CI-3', '质检任务:QC-1', '质检任务:QC-2', '质检任务:QC-3']);
  });

  it('skips relations whose target may be hidden by read permission or row scope', () => {
    const s = base();
    s.productions = [{ id: 'j1', code: 'FUL-1', orderId: 'gone' }];
    s.orders = [{ id: 'o1', code: 'SO-1', customerId: 'gone-customer' }];
    s.fulfillment.purchases = [{ id: 'p1', code: 'PO-1', orderId: 'o1', state: 'approved', supplierId: 'gone-supplier' }];
    s.fulfillment.documents = [{ id: 'd1', shipmentId: 's1', type: 'CI', status: 'issued', number: 'CI-1', title: 'CI' }, { id: 'd2', shipmentId: 'gone-shipment', type: 'PL', status: 'draft', number: 'PL-2', title: '装箱单' }];
    s.fulfillment.qcTasks = [{ id: 'q1', code: 'QC-1', source: { kind: 'orderLine', orderId: 'gone', lineId: 'l1' } }];
    expect(platformDataIssues(s, { hidden: ['orders', 'relations', 'suppliers', 'shipments', 'products', 'production', 'procurement'] })).toEqual([]);
    // 客户与供应商档案全公司共享、不按行级范围裁剪：目标缺失即为不存在，仍须判定。
    expect(platformDataIssues(s, { rowScoped: true }).map(i => `${i.kind}:${i.code}`)).toEqual(['订单:SO-1', '采购合同:PO-1', '发票:CI-1']);
    expect(platformDataIssueChecks(s, { rowScoped: true })).toEqual(['订单→客户', '采购合同→供应商', '发票→客户', '供应商票据→供应商', '报价→客户']);
  });

  it('describes the checked scope so an empty result is not read as a full pass', () => {
    expect(platformDataIssueChecks(base())).toEqual(['订单条目→订单', '发票→订单', '核销明细→发票/到账', '采购合同→订单', '出运→CI', '到账流水→公司账户', '生产→订单', '生产→采购合同', '单据→出运', '订单→客户', '采购合同→供应商', '发票→客户', '质检任务→来源对象', '供应商票据→供应商', '供应商票据→采购合同', '报价→客户']);
  });

  it('excludes domestic departed shipments without export CI and opening invoices without source orders', () => {
    const s = base();
    s.orders.push({ id: 'o-dom', code: 'SO-DOM', customerId: 'c1', tradeScope: 'domestic' });
    s.fulfillment.shipments.push({ id: 's-dom', code: 'SHP-DOM', state: 'departed', tradeScope: 'domestic', lines: [{ orderId: 'o-dom' }] });
    s.invoices.push({ id: 'inv-open', code: 'OP-INV-1', orderId: '', customerId: 'c1', opening: { asOf: '2026-01-01' } });
    expect(platformDataIssues(s)).toEqual([]);
  });
});
