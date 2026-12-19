import { describe, expect, it } from 'vitest';
import { renderTrimTaskNoticeHtml } from '../mist/trimTaskNoticePrint';
import { renderPurchaseDocumentHtml } from './purchaseDocument';
import { renderGeneratedDocumentHtml } from './generatedDocument';
import { renderCustomerStatementHtml } from './customerStatement';
import { renderQuotationDocumentHtml } from './quotationDocument';

const DOLLAR_MARKER = "$& $' $` $1 $$";
const ESCAPED_DOLLAR_MARKER = "$&amp; $&#39; $` $1 $$";
const issuer = {
  legalName: '测试公司',
  englishName: 'Test Co.',
  address: '示例路 1 号',
  englishAddress: '1 Demo Rd',
  phone: '010-00000000',
  email: 'demo@example.test',
  taxId: 'TAX-001',
};

describe('print templates <head><title> function replacer (P2-15)', () => {
  it('preserves literal $ replacement patterns in trim task notice title', () => {
    const html = renderTrimTaskNoticeHtml({
      title: `辅料通知 ${DOLLAR_MARKER}`,
      noticeNo: 'TN-001',
      issuer,
      supplier: '示例供应商',
      devCode: 'DV-1',
      devName: '示例开发',
      taskCode: 'TT-1',
      contact: '联系人',
      quantity: '10',
      unit: '米',
      dueDate: '2026-12-30',
      requirements: '按样确认',
      attachments: [],
      generatedAt: '2026-12-19T00:00:00Z',
      generatedBy: '制单人',
    } as any);
    expect(html).toContain(`<head><title>辅料通知 ${ESCAPED_DOLLAR_MARKER} TN-001</title>`);
  });

  it('preserves literal $ replacement patterns in purchase document title', () => {
    const html = renderPurchaseDocumentHtml({
      purchaseId: 'p-1',
      code: `PO-${DOLLAR_MARKER}`,
      revision: 1,
      templateVersion: 1,
      date: '2026-12-19',
      issuer,
      supplier: { name: '示例供应商', address: '' },
      orderCode: 'SO-1',
      style: 'ST-1',
      contract: {
        kind: 'purchase',
        supplier: '示例供应商',
        description: '示例面料',
        quantity: 100,
        unit: '米',
        price: 10,
        currency: 'USD',
        terms: 'T/T',
        destination: '上海',
        due: '2026-12-30',
        fileIds: [],
      },
      total: '1000.00',
      generatedAt: '2026-12-19T00:00:00Z',
      generatedBy: '制单人',
      generatedById: 'u-1',
    } as any);
    expect(html).toContain(`<head><title>PO-${ESCAPED_DOLLAR_MARKER} · 采购订单</title>`);
  });

  it('preserves literal $ replacement patterns in generated document title', () => {
    const html = renderGeneratedDocumentHtml({
      kind: 'CI',
      number: `CI-${DOLLAR_MARKER}`,
      date: '2026-12-19',
      templateVersion: 1,
      issuer,
      title: { zh: `商业发票 ${DOLLAR_MARKER}`, en: 'Commercial Invoice' },
      parties: [],
      facts: [],
      paragraphs: [],
      signatures: [],
    } as any);
    expect(html).toContain(`<head><title>CI-${ESCAPED_DOLLAR_MARKER} · 商业发票 ${ESCAPED_DOLLAR_MARKER}</title>`);
  });

  it('preserves literal $ replacement patterns in customer statement title', () => {
    const html = renderCustomerStatementHtml({
      statementNo: `SOA-${DOLLAR_MARKER}`,
      asOf: '2026-12-19',
      templateVersion: 1,
      issuer,
      customer: { name: '示例客户', code: 'C-1', city: '', country: '', terms: '' },
      sections: [],
      generatedAt: '2026-12-19T00:00:00Z',
      generatedBy: '制单人',
    } as any);
    expect(html).toContain(`<head><title>SOA-${ESCAPED_DOLLAR_MARKER} - Statement of Account</title>`);
  });

  it('preserves literal $ replacement patterns in quotation document title', () => {
    const html = renderQuotationDocumentHtml({
      code: `QT-${DOLLAR_MARKER}`,
      revision: 2,
      draft: true,
      templateVersion: 1,
      date: '2026-12-19',
      validUntil: '2026-12-31',
      currency: 'USD',
      deliveryTerms: 'FOB',
      paymentTerms: 'T/T',
      total: '100.00',
      issuer,
      customer: { name: '示例客户', city: '', country: '' },
      lines: [],
      generatedAt: '2026-12-19T00:00:00Z',
      generatedBy: '制单人',
    } as any);
    expect(html).toContain(`<head><title>QT-${ESCAPED_DOLLAR_MARKER} - Quotation V2 (DRAFT)</title>`);
  });
});
