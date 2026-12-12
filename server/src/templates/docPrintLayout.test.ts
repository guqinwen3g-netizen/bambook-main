import { describe, expect, it } from 'vitest';
import { DOC_PRINT_BASE_STYLES } from './docPrintBase';
import { renderGeneratedDocumentHtml } from './generatedDocument';
import { renderPurchaseDocumentHtml } from './purchaseDocument';
import { renderQuotationDocumentHtml } from './quotationDocument';

describe('server PDF document print templates layout regressions (B4)', () => {
  it('enforces header flex spacing, cell wrapping, and tabular-nums in DOC_PRINT_BASE_STYLES', () => {
    expect(DOC_PRINT_BASE_STYLES).toMatch(/\.doc-header\s*\{[^}]*gap:\s*24px/);
    expect(DOC_PRINT_BASE_STYLES).toMatch(/\.doc-title-block\s*\{[^}]*min-width:\s*0;[^}]*flex:\s*1/);
    expect(DOC_PRINT_BASE_STYLES).toMatch(/\.doc-meta\s*\{[^}]*flex-shrink:\s*0/);
    expect(DOC_PRINT_BASE_STYLES).toMatch(
      /table\.doc-table tbody td\s*\{[^}]*overflow-wrap:\s*anywhere;[^}]*word-break:\s*break-word;[^}]*vertical-align:\s*top/,
    );
    expect(DOC_PRINT_BASE_STYLES).toMatch(/\.num\s*\{[^}]*font-variant-numeric:\s*tabular-nums/);
  });

  it('prevents multi-page repeating tfoot and enables tabular-nums in purchaseDocument', () => {
    const html = renderPurchaseDocumentHtml({
      purchaseId: 'po-1',
      code: 'CG-2026-001',
      revision: 1,
      templateVersion: 1,
      date: '2026-10-15',
      issuer: {
        legalName: '示例纺织贸易有限公司（超长企业抬头测试）',
        englishName: 'Sample Textile Trading Co., Ltd.',
        address: '示例路 100 号',
        englishAddress: 'No.100 Sample Rd',
        phone: '0510-00000000',
        email: 'ops@example.com',
        taxId: '91320000000000000X',
      },
      supplier: { name: '示例协作工厂', address: '示例工业园 1 号' },
      orderCode: 'SO-2026-001',
      style: 'FAB-LONG-SKU-0001',
      contract: {
        kind: 'finished',
        description: '精纺羊毛斜纹面料',
        quantity: 1200,
        unit: '米',
        price: 42.5,
        currency: 'CNY',
        due: '2026-12-10',
        destination: '示例仓库',
        terms: '月结 30 天',
        note: '',
      } as any,
      total: '51000.00',
      generatedAt: '2026-10-15T00:00:00Z',
      generatedBy: '采购员',
      generatedById: 'u-buyer',
    });

    expect(html).toContain('table.doc-table tfoot{display:table-row-group}');
    expect(html).toContain('font-variant-numeric:tabular-nums');
    expect(html).toContain('gap: 24px');
    expect(html).toContain('overflow-wrap: anywhere');
  });

  it('left-aligns the first Total cell and enables tabular-nums in generatedDocument', () => {
    const html = renderGeneratedDocumentHtml({
      kind: 'CI',
      number: 'CI-2026-001',
      templateVersion: 1,
      date: '2026-10-15',
      title: { zh: '商业发票', en: 'COMMERCIAL INVOICE' },
      issuer: {
        legalName: '示例外贸公司',
        englishName: 'Sample Export Co.',
        address: '示例地址',
        englishAddress: 'Sample Address',
        phone: '',
        email: '',
      },
      parties: [],
      facts: [],
      table: {
        columns: [
          { key: 'desc', label: { zh: '品名', en: 'Description' } },
          { key: 'qty', label: { zh: '数量', en: 'Qty' }, num: true },
          { key: 'amount', label: { zh: '金额', en: 'Amount' }, num: true },
        ],
        rows: [{ desc: 'SUPERLONGUNBROKENSKU0000000000000001', qty: '100', amount: '1,250.00' }],
        totals: { qty: '100', amount: 'USD 1,250.00' },
      },
      amountInWords: 'SAY US DOLLARS ONE THOUSAND TWO HUNDRED FIFTY ONLY.',
      paragraphs: [],
      signatures: [],
    } as any);

    expect(html).toContain('table.doc-table tfoot{display:table-row-group}');
    expect(html).toContain('table.doc-table tfoot td:not(.num){text-align:left}');
    expect(html).toContain('.num{text-align:right!important;white-space:nowrap;font-variant-numeric:tabular-nums}');
    // 首列「合计 Total」不带 .num 类，从而受 :not(.num){text-align:left} 正确左对齐
    expect(html).toContain('<tfoot><tr><td>合计 <span class="en">Total</span></td><td class="num">100</td>');
  });

  it('enables tabular-nums and table-row-group tfoot in quotationDocument', () => {
    const html = renderQuotationDocumentHtml({
      code: 'QT-2026-001',
      revision: 1,
      templateVersion: 1,
      draft: false,
      date: '2026-10-15',
      validUntil: '2026-11-15',
      currency: 'USD',
      deliveryTerms: 'FOB Shanghai',
      paymentTerms: 'T/T 30%',
      total: '5,000.00',
      note: '',
      generatedAt: '2026-10-15T00:00:00Z',
      generatedBy: '业务员',
      issuer: {
        legalName: '示例外贸公司',
        englishName: 'Sample Export Co.',
        address: '示例地址',
        englishAddress: 'Sample Address',
        phone: '',
        email: '',
      },
      customer: { name: 'Sample Buyer', city: 'London', country: 'UK' },
      lines: [
        {
          no: 1,
          lineId: 'l1',
          name: 'Sample Fabric',
          style: 'ST-01',
          specification: '300g/m',
          specs: [],
          moq: '300',
          moqBelow: false,
          qty: '500',
          unit: 'm',
          price: '10.00',
          amount: '5,000.00',
        },
      ],
    } as any);

    expect(html).toContain('.doc-table .num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}');
    expect(html).toContain('tfoot{display:table-row-group}');
  });
});
