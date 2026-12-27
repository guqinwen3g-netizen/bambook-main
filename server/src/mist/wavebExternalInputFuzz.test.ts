import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { extractOfficeText, decodeXml } from './agentOfficeText';
import { extractFileText, extractMarkupXlsText } from './agentFileText';
import { htmlToPlainText, sanitizeMailAttachmentName } from './mail/service';
import { csvCellSafe, csvRowSafe } from '../_shared/csvCell';

describe('Wave B Step 4: malformed MIME, HTML, Office ZIP/XML, Markup-XLS & CSV formula fuzzing', () => {
  it('strips lone UTF-16 surrogates, ANSI escape and control entities in XML, Markup-XLS and mail HTML', () => {
    const xmlOut = decodeXml('OK&#xD800;&#xDFFF;&#x1B;[31m&#0;&#x7F;&#9;&#10;END');
    expect(xmlOut).toBe('OK[31m\t\nEND');
    expect(/[\uD800-\uDFFF\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(xmlOut)).toBe(false);

    const htmlOut = htmlToPlainText('<p>Hello&#xD800;&#xDFFF;&#x1B;&#x00;&#x7F;World</p><style>.a{color:red}</style><script>alert(1)</script><svg><script>evil()</script><text>Safe</text></svg>');
    expect(htmlOut).toContain('Hello');
    expect(htmlOut).toContain('World');
    expect(htmlOut).not.toContain('alert(1)');
    expect(htmlOut).not.toContain('evil()');
    expect(htmlOut).not.toContain('color:red');
    expect(/[\uD800-\uDFFF\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(htmlOut)).toBe(false);

    const xlsHtml = Buffer.from('<table><tr><td>PO&#xD800;&#x1B;123</td><td>&#x7F;Qty</td></tr></table>', 'utf8');
    const xlsRes = extractMarkupXlsText(xlsHtml, 4000);
    expect(xlsRes.kind).toBe('xlsx');
    expect(xlsRes.text).toContain('PO123');
    expect(/[\uD800-\uDFFF\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(xlsRes.text)).toBe(false);
  });

  it('resists adversarial ReDoS HTML, unclosed tags/comments/scripts, and surrogate split truncation in linear time', () => {
    const pathological = [
      '<a ' + 'x="'.repeat(20_000) + '>',
      '<!-- ' + 'comment '.repeat(10_000),
      '<style>' + 'body{background:url(x)}'.repeat(5_000),
      '<script>' + 'var a = 1;'.repeat(5_000),
      '<div>' + '<'.repeat(30_000) + '</div>',
    ];
    const t0 = performance.now();
    for (const payload of pathological) {
      const out = htmlToPlainText(payload);
      expect(typeof out).toBe('string');
      expect(out).not.toContain('var a = 1');
      expect(out).not.toContain('background:url');
    }
    expect(performance.now() - t0).toBeLessThan(1000);
  });

  it('sanitizes path traversal, null bytes, control chars and Windows reserved attachment filenames', () => {
    expect(sanitizeMailAttachmentName('../../etc/passwd')).not.toContain('..');
    expect(sanitizeMailAttachmentName('../../etc/passwd')).not.toContain('/');
    expect(sanitizeMailAttachmentName('po\x00\x1b\r\n.xlsx')).not.toMatch(/[\x00-\x1f\x7f]/);
    expect(sanitizeMailAttachmentName('a'.repeat(500) + '.pdf').length).toBeLessThanOrEqual(180);
    expect(sanitizeMailAttachmentName('')).toBeTruthy();
  });

  it('rejects a crafted OOXML ZIP bomb whose uncompressed XML exceeds 30MB while tiny compressed', async () => {
    const zip = new JSZip();
    zip.file('word/document.xml', '<w:document><w:body><w:p><w:r><w:t>' + 'A'.repeat(31 * 1024 * 1024) + '</w:t></w:r></w:p></w:body></w:document>');
    const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
    // Compressed size is tiny (~35KB), uncompressed is >31MB!
    expect(buf.byteLength).toBeLessThan(200 * 1024);
    const res = await extractOfficeText('docx', buf, 4000);
    expect(res.text).toBe('');
    expect(res.unreadable).toBe(true);
    expect(res.reason).toContain('过大');
  }, 15000);

  it('ignores Billion Laughs DOCTYPE entities and external/traversal OOXML relationships safely', async () => {
    const zip = new JSZip();
    const billionLaughs = `<?xml version="1.0"?>
<!DOCTYPE lolz [
  <!ENTITY lol "lol">
  <!ENTITY lol1 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
  <!ENTITY lol2 "&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;">
]>
<w:document><w:body><w:p><w:r><w:t>SafeText &lol2;</w:t></w:r></w:p></w:body></w:document>`;
    zip.file('word/document.xml', billionLaughs);
    zip.file('xl/_rels/workbook.xml.rels', `<Relationships>
      <Relationship Id="rId1" Target="http://169.254.169.254/latest/meta-data/" TargetMode="External"/>
      <Relationship Id="rId2" Target="../../etc/passwd"/>
    </Relationships>`);
    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    const t0 = performance.now();
    const res = await extractOfficeText('docx', buf, 4000);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(res.text).toContain('SafeText');
    expect(res.text.length).toBeLessThan(200);
  });

  it('handles UTF-16 LE/BE and GB18030 HTML-table .xls exports and rejects corrupt truncated binaries cleanly', async () => {
    const html = '<html><body><table><tr><th>PO</th><th>品名</th></tr><tr><td>PO-99</td><td>全棉斜纹</td></tr></table></body></html>';
    // UTF-16 LE with BOM
    const lePayload = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(html, 'utf16le')]);
    const leRes = extractMarkupXlsText(lePayload, 4000);
    expect(leRes.kind).toBe('xlsx');
    expect(leRes.text).toContain('PO-99');
    expect(leRes.text).toContain('全棉斜纹');

    // UTF-16 BE with BOM
    const swapped = Buffer.from(html, 'utf16le');
    for (let i = 0; i < swapped.length; i += 2) {
      const tmp = swapped[i];
      swapped[i] = swapped[i + 1];
      swapped[i + 1] = tmp;
    }
    const bePayload = Buffer.concat([Buffer.from([0xfe, 0xff]), swapped]);
    const beRes = extractMarkupXlsText(bePayload, 4000);
    expect(beRes.kind).toBe('xlsx');
    expect(beRes.text).toContain('PO-99');
    expect(beRes.text).toContain('全棉斜纹');

    // Truncated corrupt ZIP/DOCX & fake PDF never crash
    const badDocx = await extractFileText({ name: 'corrupt.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, Buffer.from('PK\x03\x04broken'));
    expect(badDocx.text).toBe('');
    const badPdf = await extractFileText({ name: 'corrupt.pdf', mimeType: 'application/pdf' }, Buffer.from('%PDF-1.4\n%%truncated'));
    expect(typeof badPdf.text).toBe('string');
  });

  it('neutralizes all spreadsheet CSV formula injection vectors including leading whitespace while preserving negative numbers', () => {
    const attacks = [
      "=CMD|'/c calc'!A0",
      '  =HYPERLINK("https://evil.invalid","click")',
      '+1+1',
      '-2+3',
      '@SUM(A1:A10)',
      '\t=1+1',
      '\r=1+1',
    ];
    for (const attack of attacks) {
      const escaped = csvCellSafe(attack);
      const unwrapped = escaped.startsWith('"') ? escaped.slice(1, -1).replace(/""/g, '"') : escaped;
      expect(unwrapped.startsWith("'"), `should neutralize: ${JSON.stringify(attack)} -> ${escaped}`).toBe(true);
    }
    expect(csvCellSafe(-123.45)).toBe('-123.45');
    expect(csvCellSafe('-123.45')).toBe('-123.45');
    expect(csvCellSafe('-1,234.50')).toBe('"-1,234.50"');
    expect(csvRowSafe(['Normal', '=1+1', -50])).toBe("Normal,'=1+1,-50");
  });
});
