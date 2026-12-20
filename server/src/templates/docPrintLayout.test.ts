import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { DOC_PRINT_BASE_STYLES, pageNumberCss, renderDocStamp, safeDataImageUrl } from './docPrintBase';
import { renderCustomerStatementHtml } from './customerStatement';
import { renderDevelopmentNoticeHtml } from './developmentNotice';
import { renderGeneratedDocumentHtml } from './generatedDocument';
import { renderPurchaseDocumentHtml } from './purchaseDocument';
import { renderQuotationDocumentHtml } from './quotationDocument';
import { buildTrimTaskNotice } from '../mist/trimTaskNoticePrint';

describe('server PDF document print templates layout regressions (B4)', () => {
  it('enforces header flex spacing, cell wrapping, and tabular-nums in DOC_PRINT_BASE_STYLES', () => {
    expect(DOC_PRINT_BASE_STYLES).toMatch(/\.doc-header\s*\{[^}]*gap:\s*24px/);
    expect(DOC_PRINT_BASE_STYLES).toMatch(/\.doc-title-block\s*\{[^}]*min-width:\s*0;[^}]*flex:\s*1/);
    expect(DOC_PRINT_BASE_STYLES).toMatch(/\.doc-meta\s*\{[^}]*flex-shrink:\s*0/);
    expect(DOC_PRINT_BASE_STYLES).toMatch(
      /table\.doc-table tbody td\s*\{[^}]*overflow-wrap:\s*anywhere;[^}]*word-break:\s*break-word;[^}]*vertical-align:\s*top/,
    );
    expect(DOC_PRINT_BASE_STYLES).toMatch(/\.num\s*\{[^}]*font-variant-numeric:\s*tabular-nums;[^}]*white-space:\s*nowrap/);
    expect(DOC_PRINT_BASE_STYLES).toMatch(/thead\s*\{\s*display:\s*table-header-group;\s*\}/);
    expect(DOC_PRINT_BASE_STYLES).toMatch(/tfoot\s*\{\s*display:\s*table-footer-group;\s*\}/);
    expect(DOC_PRINT_BASE_STYLES).toMatch(
      /tr,\s*\.doc-footer,\s*\.doc-totals,\s*\.doc-party,\s*\.doc-notes\s*\{[^}]*break-inside:\s*avoid;[^}]*page-break-inside:\s*avoid/,
    );
    expect(DOC_PRINT_BASE_STYLES).toMatch(
      /\.doc-party \.name,\s*\.doc-party \.detail,\s*\.doc-notes\s*\{[^}]*overflow-wrap:\s*anywhere;[^}]*word-break:\s*break-word/,
    );
  });

  it('builds safe @page numbering CSS with and without docNo and blocks CSS/style injection', () => {
    const withNo = pageNumberCss('CI-2026-001');
    expect(withNo).toContain('@page{size:A4;@bottom-right{content:"CI-2026-001 · " counter(page) " / " counter(pages);');

    const withoutNo = pageNumberCss();
    expect(withoutNo).toContain('@page{size:A4;@bottom-right{content:counter(page) " / " counter(pages);');
    expect(pageNumberCss('   ')).toBe(withoutNo);

    const injected = pageNumberCss('DOC-1"}\n\r\\</style><script>alert(1)</script>\0');
    expect(injected).not.toContain('</style>');
    expect(injected).not.toContain('<script>');
    expect(injected).not.toMatch(/[\r\n\0]/);
    expect(injected).toContain('\\22 ');
    expect(injected).toContain('\\7d ');
    expect(injected).toContain('\\a ');
    expect(injected).toContain('\\d ');
    expect(injected).toContain('\\5c ');
    expect(injected).toContain('\\fffd ');
    // 外层花括号配平：仅 @page{ ... @bottom-right{ ... }}
    expect(injected.match(/\{/g)?.length).toBe(2);
    expect(injected.match(/\}/g)?.length).toBe(2);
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
    expect(html).toContain('@page{size:A4;@bottom-right{content:"CG-2026-001 · " counter(page) " / " counter(pages);');
    expect(html).toContain('.terms{break-inside:avoid;page-break-inside:avoid}');
    expect(html).toMatch(/\.doc-party \.detail\{[^}]*overflow-wrap:anywhere/);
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
    expect(html).toContain('.doc-section{break-inside:avoid;page-break-inside:avoid}');
    expect(html).toMatch(/\.words\{[^}]*overflow-wrap:anywhere/);
    expect(html).toContain('@page{size:A4;@bottom-right{content:"CI-2026-001 · " counter(page) " / " counter(pages);');
    // 首列「合计 Total」不带 .num 类，从而受 :not(.num){text-align:left} 正确左对齐
    expect(html).toContain('<tfoot><tr><td>合计 <span class="en">Total</span></td><td class="num">100</td>');

    for (const [kind, number, zh, en] of [
      ['PI', 'PI-2026-001', '形式发票', 'PROFORMA INVOICE'],
      ['PL', 'PL-2026-001', '装箱单', 'PACKING LIST'],
      ['CONTRACT', 'SC-2026-001', '销售合同', 'SALES CONTRACT'],
    ] as const) {
      const variantHtml = renderGeneratedDocumentHtml({
        kind,
        number,
        templateVersion: 1,
        date: '2026-10-15',
        title: { zh, en },
        issuer: { legalName: '示例外贸公司', englishName: 'Sample Export Co.', address: '', englishAddress: '', phone: '', email: '' },
        parties: [],
        facts: [],
        paragraphs: [{ title: { zh: '条款', en: 'Terms' }, text: 'Sample terms' }],
        signatures: [],
      } as any);
      expect(variantHtml).toContain(`@page{size:A4;@bottom-right{content:"${number} · " counter(page) " / " counter(pages);`);
      expect(variantHtml).toContain('.doc-section{break-inside:avoid;page-break-inside:avoid}');
    }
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
    expect(html).toContain('page-break-inside:avoid');
    expect(html).toContain('.doc-party .detail,.doc-notes{overflow-wrap:anywhere;word-break:break-word}');
    expect(html).toContain('@page{size:A4;@bottom-right{content:"QT-2026-001 · " counter(page) " / " counter(pages);');
  });

  it('protects summary/aging blocks, wraps remit rows, and renders @page numbers in customerStatement', () => {
    const html = renderCustomerStatementHtml({
      statementNo: 'SOA-2026-001',
      templateVersion: 2,
      asOf: '2026-10-31',
      generatedAt: '2026-10-31T08:00:00Z',
      generatedBy: '财务专员',
      issuer: {
        legalName: '示例外贸公司',
        englishName: 'Sample Export Co.',
        address: '示例地址',
        englishAddress: 'Sample Address',
        phone: '',
        email: '',
      },
      customer: { code: 'CUS-01', name: 'Sample Buyer', city: 'London', country: 'UK', terms: 'T/T 30 days' },
      sections: [
        {
          currency: 'USD',
          lines: [
            {
              code: 'CI-2026-001',
              reference: 'SO-2026-001',
              issuedAt: '2026-10-01',
              due: '2026-10-31',
              amount: '1000.00',
              received: '200.00',
              credited: '0.00',
              open: '800.00',
              daysOverdue: 0,
              bankCharges: '0.00',
              writtenOff: '0.00',
            },
          ],
          unapplied: [],
          totalOpen: '800.00',
          totalUnapplied: '0.00',
          net: '800.00',
          aging: [{ bucket: 'not-due', amount: '800.00' }],
          remit: [{ accountName: 'SAMPLEEXPORTVERYLOOOOOOOOOOONGACCOUNTNAME', bankName: 'Sample Bank', accountNo: '0000111122223333', swift: 'SMPLCNSH' }],
        },
      ],
    } as any);

    expect(html).toMatch(/\.summary\{[^}]*break-inside:avoid;page-break-inside:avoid/);
    expect(html).toMatch(/\.aging\{[^}]*break-inside:avoid;page-break-inside:avoid/);
    expect(html).toMatch(/\.remit-row\{[^}]*overflow-wrap:anywhere/);
    expect(html).toContain('@page{size:A4;@bottom-right{content:"SOA-2026-001 · " counter(page) " / " counter(pages);');
  });

  it('unlocks multi-row [data-materials] table pagination and formats quantity column in developmentNotice', () => {
    const html = renderDevelopmentNoticeHtml({
      domain: 'garment',
      title: '成衣试样通知单',
      factory: '示例样衣厂',
      devId: 'dev-1',
      devCode: 'DEV-G-1',
      devName: '示例大衣',
      versionId: 'v-1',
      versionLabel: 'R1-A-1',
      roundNumber: 1,
      roundTargetDate: '2026-11-15',
      style: 'ST-G-001',
      category: '外套',
      season: 'AW',
      color: '深灰',
      fabric: '羊毛呢',
      sizeBase: 'M',
      fabricRequirements: [],
      commonRequirements: '按工艺单执行',
      extraRequirements: '',
      materials: [
        {
          position: '门襟',
          sku: 'BTN-001',
          name: '牛角扣',
          specification: '22L',
          perPiece: '6',
          unit: '粒',
          colorMode: '顺色',
          color: '深灰',
          colorReference: '',
          provider: '我司提供',
          nature: '客供',
          technical: [],
        },
      ],
      sampleForm: '头样',
      sampleQuantity: 3,
      sampleUnit: '件',
      dueDate: '2026-11-15',
      attachments: [],
      issuer: { legalName: '示例公司', englishName: '', address: '', phone: '', email: '' },
      noticeNo: 'DEV-G-1-R1-A-1-N01',
      seq: 1,
      templateVersion: 1,
      generatedAt: '2026-10-16T08:00:00Z',
      generatedBy: '开发员',
      generatedById: 'u-1',
    });

    expect(html).toContain('<section class="block-flow" data-materials>');
    expect(html).not.toContain('<section class="block" data-materials>');
    expect(html).toContain('.block-flow,[data-materials]{margin-top:12px;break-inside:auto;page-break-inside:auto}');
    expect(html).toContain('[data-materials] thead{display:table-header-group}');
    expect(html).toContain('[data-materials] tr{break-inside:avoid;page-break-inside:avoid}');
    expect(html).toContain('[data-materials] td:nth-child(3),[data-materials] td.num{font-variant-numeric:tabular-nums;white-space:nowrap}');
    expect(html).toContain('<td class="num">6 粒</td>');
    expect(html).toContain('@page{size:A4;@bottom-right{content:"DEV-G-1-R1-A-1-N01 · " counter(page) " / " counter(pages);');
  });

  it('applies break-inside guards, long-text wrapping, and safe @page numbers in trimTaskNoticePrint', async () => {
    let capturedHtml = '';
    const fakePdf = Buffer.from('%PDF-1.4\nmock\n%%EOF');
    const sha = createHash('sha256').update(fakePdf).digest('hex');

    await buildTrimTaskNotice(
      {
        title: '辅料打样通知单',
        noticeNo: 'TRM-2026-001',
        devCode: 'DEV-G-1',
        devName: '示例大衣',
        taskCode: 'TASK-TRM-1',
        supplier: '示例辅料商',
        contact: '联系人',
        quantity: '50',
        unit: '套',
        dueDate: '2026-11-20',
        requirements: 'SUPERLONGUNBROKENTRIMREQUIREMENTSTRING000000000000001',
        attachments: [{ name: 'trim-spec.pdf' }],
        generatedBy: '开发员',
        issuer: { legalName: '示例公司', address: '示例路 1 号', phone: '0510-00000000' },
      } as any,
      async (html) => {
        capturedHtml = html;
        return { pdf: fakePdf, bytes: fakePdf.length, sha, generatedAt: '2026-10-16T08:00:00Z', format: 'A4' };
      },
    );

    expect(capturedHtml).toContain('@page{size:A4;@bottom-right{content:"TRM-2026-001 · " counter(page) " / " counter(pages);');
    expect(capturedHtml).toContain('tr,.doc-footer{break-inside:avoid;page-break-inside:avoid}');
    expect(capturedHtml).toMatch(/\.trim-requirements\{[^}]*overflow-wrap:anywhere/);
  });

  it('enforces safeDataImageUrl allowlist on doc stamps and generated document images/seals', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    const jpg = 'data:image/jpeg;base64,/9j/4AAQ=';
    const jpegWithNewline = 'data:image/jpg;base64,/9j/\n4AAQ ';
    const webp = 'data:image/webp;base64,UklGRh4=';
    const gif = 'DATA:IMAGE/GIF;BASE64,R0lGODlh';

    expect(safeDataImageUrl(png)).toBe(png);
    expect(safeDataImageUrl(jpg)).toBe(jpg);
    expect(safeDataImageUrl(jpegWithNewline)).toBe('data:image/jpg;base64,/9j/4AAQ');
    expect(safeDataImageUrl(webp)).toBe(webp);
    expect(safeDataImageUrl(gif)).toBe(gif);

    for (const unsafe of [
      '',
      null,
      undefined,
      'https://evil.example/a.png',
      'http://127.0.0.1:8081/internal.png',
      'javascript:alert(1)',
      'data:image/svg+xml;base64,PHN2Zy8+',
      'data:image/svg+xml,<svg onload=alert(1)>',
      'data:text/html;base64,PHNjcmlwdD4=',
      '/uploads/local.png',
      'data:image/png;base64,AAA" onerror="alert(1)',
    ]) {
      expect(safeDataImageUrl(unsafe), String(unsafe)).toBe('');
      expect(renderDocStamp({ id: 's1', name: 'seal', imageDataUrl: unsafe as any })).toBe('');
    }
    expect(renderDocStamp({ id: 's1', name: 'seal', imageDataUrl: png })).toBe(
      `<img class="doc-stamp" src="${png}" alt="seal" />`,
    );

    const html = renderGeneratedDocumentHtml(
      {
        kind: 'LOOKBOOK',
        number: 'LB-SEC-1',
        templateVersion: 1,
        date: '2026-12-20',
        title: { zh: '画册', en: 'LOOKBOOK' },
        issuer: { legalName: '示例', englishName: '', address: '', englishAddress: '', phone: '', email: '' },
        parties: [],
        facts: [],
        table: {
          columns: [{ key: 'img', label: { zh: '图', en: 'Img' }, image: true }],
          rows: [{ img: 'ok' }, { img: 'https' }, { img: 'svg' }, { img: 'js' }],
        },
        paragraphs: [],
        signatures: [{ label: { zh: '出具方', en: 'Issuer' }, name: '示例' }],
      } as any,
      {
        sealDataUrl: 'data:image/svg+xml;base64,PHN2Zy8+',
        images: {
          ok: webp,
          https: 'https://evil.example/track.png',
          svg: 'data:image/svg+xml;base64,PHN2Zy8+',
          js: 'javascript:alert(1)',
        },
      },
    );
    expect(html.match(/class="doc-thumb"/g)).toHaveLength(1);
    expect(html).toContain(`src="${webp}"`);
    expect(html).not.toContain('evil.example');
    expect(html).not.toContain('image/svg+xml');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('class="doc-seal"');
  });

  it('rejects invalid safeDataImageUrl headers before scanning/replacing large payloads', () => {
    const bigPayload = 'A B C D '.repeat(1024);
    const badHeaders = [
      `data:image/svg+xml;base64,${bigPayload}`,
      `data:text/html;base64,${bigPayload}`,
      `data:image/png;charset=utf-8;base64,${bigPayload}`,
      `https://evil.example/img,${bigPayload}`,
    ];
    const replaceSpy = vi.spyOn(String.prototype, 'replace');
    let badResults: string[] = [];
    let badReplaceCalls = -1;
    let validResult = '';
    let validReplaceCalls = -1;
    try {
      badResults = badHeaders.map((raw) => safeDataImageUrl(raw));
      badReplaceCalls = replaceSpy.mock.calls.length;
      replaceSpy.mockClear();
      validResult = safeDataImageUrl('data:image/png;base64,iVBOR\nw0KGgo=');
      validReplaceCalls = replaceSpy.mock.calls.length;
    } finally {
      replaceSpy.mockRestore();
    }
    expect(badResults).toEqual(badHeaders.map(() => ''));
    expect(badReplaceCalls).toBe(0);
    expect(validResult).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(validReplaceCalls).toBe(1);
    expect(safeDataImageUrl('data:image/png;base64,')).toBe('');
    expect(safeDataImageUrl('data:image/png;base64, \n\t ')).toBe('');
  });

  it('NIT-3 ignores inherited prototype keys in generatedDocument options.images via own-property check', () => {
    const proto = { inherited: 'data:image/png;base64,iVBORw0KGgo=' };
    const images = Object.create(proto) as Record<string, string>;
    images.own = 'data:image/png;base64,iVBORw0KGgo=';
    const html = renderGeneratedDocumentHtml(
      {
        kind: 'LOOKBOOK',
        number: 'LB-2026-001',
        templateVersion: 1,
        date: '2026-10-15',
        title: { zh: '样本画册', en: 'LOOKBOOK' },
        issuer: { legalName: '示例公司', englishName: '', address: '', englishAddress: '', phone: '', email: '' },
        parties: [],
        facts: [],
        table: {
          columns: [{ key: 'img', label: { zh: '图', en: 'Image' }, image: true }],
          rows: [{ img: 'inherited' }, { img: 'own' }],
        },
        paragraphs: [],
        signatures: [],
      } as any,
      { images },
    );
    expect(html.match(/class="doc-thumb"/g)).toHaveLength(1);
  });
});
