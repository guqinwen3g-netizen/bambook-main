import {expect,it,vi} from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
const workerConstructCalls: Array<{ options: Record<string, unknown> }> = [];
let activeWorkers = 0;
let maxActiveWorkers = 0;
vi.mock('node:worker_threads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:worker_threads')>();
  class TrackingWorker extends actual.Worker {
    constructor(filename: string | URL, options?: ConstructorParameters<typeof actual.Worker>[1]) {
      workerConstructCalls.push({ options: options ? { ...options } : {} });
      activeWorkers += 1;
      if (activeWorkers > maxActiveWorkers) maxActiveWorkers = activeWorkers;
      super(filename, options);
    }
    override async terminate() {
      try {
        return await super.terminate();
      } finally {
        activeWorkers = Math.max(0, activeWorkers - 1);
      }
    }
  }
  return { ...actual, Worker: TrackingWorker };
});
import {extractFileText,fileTextLimit,FILE_TEXT_DEFAULT,parseLegacyXlsInWorker,parsePdfInWorker} from './agentFileText';
const bytes=(text:string)=>new TextEncoder().encode(text);
function blankPdf(count:number){
 const objects=['<</Type/Catalog/Pages 2 0 R>>',`<</Type/Pages/Kids[${Array.from({length:count},(_,i)=>`${3+i*2} 0 R`).join(' ')}]/Count ${count}>>`];
 for(let i=0;i<count;i++){objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 100]/Contents ${4+i*2} 0 R/Resources<<>>>>`);objects.push('<</Length 0>>\nstream\n\nendstream');}
 let out='%PDF-1.4\n';const offsets:number[]=[];for(const [i,o] of objects.entries()){offsets.push(out.length);out+=`${i+1} 0 obj\n${o}\nendobj\n`;}
 const xref=out.length;out+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n${offsets.map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<</Size ${objects.length+1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;return bytes(out);
}
it.each([1,21])('does not turn PDF page counters into business text, preserving the page limit (%i pages)',async count=>{
 const r=await extractFileText({name:'scan.pdf',mimeType:'application/pdf'},blankPdf(count),200);
 expect(r).toMatchObject({kind:'pdf',text:'',truncated:count>20,pages:count});
 expect(r.reason).toContain('未提取到文字');
 if(count>20)expect(r.reason).toContain('20');
});
/** Smallest valid one-page PDF whose content stream draws the given text. */
function pdf(text:string){
 const objects=['<</Type/Catalog/Pages 2 0 R>>','<</Type/Pages/Kids[3 0 R]/Count 1>>','<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',null,'<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
 const stream=`BT /F1 12 Tf 10 50 Td (${text}) Tj ET`;objects[3]=`<</Length ${stream.length}>>\nstream\n${stream}\nendstream`;
 let out='%PDF-1.4\n';const offsets:number[]=[];objects.forEach((o,i)=>{offsets.push(out.length);out+=`${i+1} 0 obj\n${o}\nendobj\n`;});
 const xref=out.length;out+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n${offsets.map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<</Size ${objects.length+1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
 return bytes(out);
}
it('extracts bounded plain text and marks truncation',async()=>{
 const r=await extractFileText({name:'notes.txt',mimeType:'text/plain'},bytes('line one\n\n\n\nline two '+'x'.repeat(500)),200);
 expect(r.kind).toBe('text');expect(r.text.length).toBe(200);expect(r.truncated).toBe(true);expect(r.text).toContain('line one\n\nline two');
 const small=await extractFileText({name:'a.csv',mimeType:'application/octet-stream'},bytes('a,b\n1,2'),FILE_TEXT_DEFAULT);
 expect(small).toMatchObject({kind:'text',text:'a,b\n1,2',truncated:false});
});
it('reads text from a PDF and reports page count',async()=>{
 const r=await extractFileText({name:'po.pdf',mimeType:'application/pdf'},pdf('Order PO-778 confirmed'),4000);
 expect(r.kind).toBe('pdf');expect(r.text).toContain('PO-778');expect(r.pages).toBe(1);expect(r.truncated).toBe(false);
});
it('says plainly when a file cannot be read instead of guessing',async()=>{
 expect(await extractFileText({name:'x.pdf',mimeType:'application/pdf'},bytes('not a pdf'),500)).toMatchObject({kind:'unreadable'});
 expect(await extractFileText({name:'x.pdf',mimeType:'application/pdf'},bytes('%PDF-1.4 garbage'),500)).toMatchObject({kind:'unreadable',text:''});
 expect(await extractFileText({name:'photo.png',mimeType:'image/png'},new Uint8Array([137,80,78,71]),500)).toMatchObject({kind:'unsupported',text:''});
 expect(await extractFileText({name:'sheet.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'},new Uint8Array(10),500)).toMatchObject({kind:'unreadable'});
 expect(await extractFileText({name:'old.xls',mimeType:'application/vnd.ms-excel'},new Uint8Array(10),500)).toMatchObject({kind:'unreadable'});
 expect(await extractFileText({name:'old.doc',mimeType:'application/msword'},new Uint8Array(10),500)).toMatchObject({kind:'unsupported',reason:expect.stringContaining('旧版')});
 expect(await extractFileText({name:'bin.txt',mimeType:'text/plain'},new Uint8Array(Array.from({length:200},()=>0xff)),500)).toMatchObject({kind:'unreadable'});
});
it('extracts text from legacy .xls spreadsheets cleanly inside an isolated worker without main-thread XLSX.read',async()=>{
 workerConstructCalls.length=0;
 const wb=XLSX.utils.book_new();
 XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['PO#','Qty','Price'],['PO-9001',1200,8.9]]),'Orders');
 const xlsBytes=new Uint8Array(XLSX.write(wb,{type:'buffer',bookType:'xls'}));
 const res=await extractFileText({name:'po-list.xls',mimeType:'application/vnd.ms-excel'},xlsBytes,4000);
 expect(res).toMatchObject({kind:'xlsx',truncated:false,sheets:['Orders']});
 expect(res.text).toContain('[Orders]');
 expect(res.text).toContain('PO-9001');
 expect(res.text).toContain('1200');
 expect(workerConstructCalls).toHaveLength(1);
 expect(workerConstructCalls[0].options).toMatchObject({
   eval: true,
   execArgv: [],
   env: {},
   resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 },
 });
});
it('refuses oversized sources and validates the character limit',async()=>{
 expect(await extractFileText({name:'big.txt',mimeType:'text/plain'},new Uint8Array(21*1024*1024),500)).toMatchObject({kind:'unsupported'});
 expect(fileTextLimit(undefined)).toBe(FILE_TEXT_DEFAULT);
 for(const bad of [0,199,20001,1.5,'8000',null])expect(()=>fileTextLimit(bad)).toThrow(RangeError);
});

it('falls back to GB18030 for Chinese GBK/GB18030 CSV files and reports encoding metadata', async () => {
  // GBK/GB18030 bytes for "订单号,客户,金额\nSO-1,上海,100"
  const gbkCsv = new Uint8Array([
    0xb6, 0xa9, 0xb5, 0xa5, 0xba, 0xc5, 0x2c, 0xbf, 0xcd, 0xbb, 0xa7, 0x2c, 0xbd, 0xf0, 0xb6, 0xee, 0x0a,
    0x53, 0x4f, 0x2d, 0x31, 0x2c, 0xc9, 0xcf, 0xba, 0xa3, 0x2c, 0x31, 0x30, 0x30,
  ]);
  const res = await extractFileText({ name: '银行流水.csv', mimeType: 'text/csv' }, gbkCsv, 500);
  expect(res).toMatchObject({ kind: 'text', encoding: 'gb18030', text: '订单号,客户,金额\nSO-1,上海,100', truncated: false });

  // Mostly ASCII CSV with just a few GBK Chinese header chars (< 5% bad in UTF-8) should still decode cleanly as GB18030
  const longAsciiRows = '\nSO-2026-0001,USD,12500.00'.repeat(15);
  const mixedGbk = Buffer.concat([Buffer.from(gbkCsv), Buffer.from(longAsciiRows, 'ascii')]);
  const mixedRes = await extractFileText({ name: 'statement.csv', mimeType: 'text/csv' }, new Uint8Array(mixedGbk), 2000);
  expect(mixedRes.kind).toBe('text');
  expect(mixedRes.encoding).toBe('gb18030');
  expect(mixedRes.text).toContain('订单号,客户,金额');

  const utf8Res = await extractFileText({ name: 'utf8.csv', mimeType: 'text/csv' }, bytes('订单号,金额\nSO-2,500'), 500);
  expect(utf8Res).toMatchObject({ kind: 'text', encoding: 'utf-8', text: '订单号,金额\nSO-2,500' });
});

async function makeSimpleXlsxZip(sheetName: string, cellValue: string): Promise<Uint8Array> {
  const z = new JSZip();
  z.file('xl/workbook.xml', `<workbook><sheets><sheet name="${sheetName}" r:id="r1"/></sheets></workbook>`);
  z.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>');
  z.file('xl/worksheets/sheet1.xml', `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${cellValue}</t></is></c></row></sheetData></worksheet>`);
  return await z.generateAsync({ type: 'uint8array' });
}

it('routes spoofed ZIP .xls and mislabeled text/plain .xlsx to bounded OOXML extraction without spawning XLS worker (P1-1)', async () => {
  const xlsxZip = await makeSimpleXlsxZip('Orders', 'ZIP-SAFE-101');
  workerConstructCalls.length = 0;
  const spoofedXls = await extractFileText({ name: 'spoofed.xls', mimeType: 'application/vnd.ms-excel' }, xlsxZip, 2000);
  expect(spoofedXls).toMatchObject({ kind: 'xlsx', truncated: false, sheets: ['Orders'] });
  expect(spoofedXls.text).toContain('ZIP-SAFE-101');

  const mislabeledXlsx = await extractFileText({ name: 'mislabeled.xlsx', mimeType: 'text/plain' }, xlsxZip, 2000);
  expect(mislabeledXlsx).toMatchObject({ kind: 'xlsx', truncated: false, sheets: ['Orders'] });
  expect(mislabeledXlsx.text).toContain('ZIP-SAFE-101');

  const badZip = new JSZip();
  badZip.file('hello.txt', 'not a workbook');
  const badZipBytes = await badZip.generateAsync({ type: 'uint8array' });
  const badXls = await extractFileText({ name: 'not-xlsx.xls', mimeType: 'application/vnd.ms-excel' }, badZipBytes, 2000);
  expect(badXls).toMatchObject({ kind: 'unreadable', text: '' });

  expect(workerConstructCalls).toHaveLength(0);
});

it('extracts HTML table and SpreadsheetML 2003 XML .xls safely in-memory without spawning XLS worker and keeps CSV with xls MIME readable (W4-A P0-2)', async () => {
  workerConstructCalls.length = 0;

  // 1) Legacy ERP HTML <table> disguised as .xls (with style/script, <br>, entities, unclosed tags)
  const htmlXls = [
    '<!DOCTYPE html><html><head><meta charset="utf-8"><style>td{color:red}</style><script>alert(1)</script></head>',
    '<body><table><caption>Mock Orders</caption>',
    '<tr><th>PO#</th><th>Buyer</th><th>Qty &amp; Unit</th><th>Price</th></tr>',
    '<tr><td>PO-HTML-01<td>Mock Apparel &lt;Co&gt;<br/>North<td>500&nbsp;PCS<td>&#36;18.50 &#x20AC;</tr>',
    '</table></body></html>',
  ].join('\n');
  const htmlRes = await extractFileText({ name: 'export.xls', mimeType: 'application/vnd.ms-excel' }, bytes(htmlXls), 2000);
  expect(htmlRes).toMatchObject({ kind: 'xlsx', truncated: false, sheets: ['Mock Orders'] });
  expect(htmlRes.text).toContain('[Mock Orders]');
  expect(htmlRes.text).toContain('PO#\tBuyer\tQty & Unit\tPrice');
  expect(htmlRes.text).toContain('PO-HTML-01\tMock Apparel <Co> North\t500 PCS\t$18.50 €');
  expect(htmlRes.text).not.toContain('alert(1)');
  expect(htmlRes.text).not.toContain('color:red');

  // 2) HTML .xls mislabeled with text/html MIME still routes through clean table extractor
  const htmlMimeRes = await extractFileText({ name: 'erp-report.xls', mimeType: 'text/html' }, bytes('<table><tr><td>SKU-1</td><td>120</td></tr></table>'), 2000);
  expect(htmlMimeRes).toMatchObject({ kind: 'xlsx', truncated: false, sheets: ['Sheet1'] });
  expect(htmlMimeRes.text).toBe('[Sheet1]\nSKU-1\t120');

  // 3) GB18030 Chinese HTML .xls exported by legacy domestic ERP
  // "<table><tr><th>客户</th><th>数量</th></tr><tr><td>模拟买方</td><td>300</td></tr></table>"
  const gbHtml = new Uint8Array([
    ...bytes('<table><tr><th>'),
    0xbf, 0xcd, 0xbb, 0xa7, // 客户
    ...bytes('</th><th>'),
    0xca, 0xfd, 0xc1, 0xbf, // 数量
    ...bytes('</th></tr><tr><td>'),
    0xc4, 0xa3, 0xc4, 0xe2, 0xc2, 0xf2, 0xb7, 0xbd, // 模拟买方
    ...bytes('</td><td>300</td></tr></table>'),
  ]);
  const gbHtmlRes = await extractFileText({ name: 'cn-erp.xls', mimeType: 'application/vnd.ms-excel' }, gbHtml, 2000);
  expect(gbHtmlRes).toMatchObject({ kind: 'xlsx', truncated: false, sheets: ['Sheet1'] });
  expect(gbHtmlRes.text).toContain('客户\t数量');
  expect(gbHtmlRes.text).toContain('模拟买方\t300');

  // 4) SpreadsheetML 2003 XML .xls (with ss:Name, ss:Index, comments skipped, CDATA & entities)
  const xmlXls = [
    '\uFEFF<?xml version="1.0" encoding="UTF-8"?>',
    '<?mso-application progid="Excel.Sheet"?>',
    '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">',
    '  <Styles><Style ss:ID="Default"><Font ss:FontName="Arial"/></Style></Styles>',
    '  <Worksheet ss:Name="PO &amp; Lines">',
    '    <Table>',
    '      <Row><Cell><Data ss:Type="String">PO#</Data></Cell><Cell ss:Index="3"><Data ss:Type="String">Qty</Data></Cell></Row>',
    '      <Row><Cell><Data ss:Type="String"><![CDATA[PO-XML-88]]></Data><Comment><Data>Internal Note</Data></Comment></Cell><Cell ss:Index="3"><Data ss:Type="Number">650</Data></Cell></Row>',
    '    </Table>',
    '  </Worksheet>',
    '</Workbook>',
  ].join('\n');
  const xmlRes = await extractFileText({ name: 'legacy-2003.xls', mimeType: 'application/vnd.ms-excel' }, bytes(xmlXls), 2000);
  expect(xmlRes).toMatchObject({ kind: 'xlsx', truncated: false, sheets: ['PO & Lines'] });
  expect(xmlRes.text).toContain('[PO & Lines]');
  expect(xmlRes.text).toContain('PO#\t\tQty');
  expect(xmlRes.text).toContain('PO-XML-88\t\t650');
  expect(xmlRes.text).not.toContain('Internal Note');

  // 5) Empty SpreadsheetML XML returns empty-text notice cleanly
  const emptyXmlRes = await extractFileText({ name: 'empty.xls', mimeType: 'application/vnd.ms-excel' }, bytes('\uFEFF  <?xml version="1.0"?><Workbook/>'), 2000);
  expect(emptyXmlRes).toMatchObject({ kind: 'xlsx', text: '', truncated: false });
  expect(emptyXmlRes.reason).toContain('没有可提取的文字');

  // 6) Bounded DoS protection: >2000 rows capped with truncated=true and malformed unclosed comment/tag never hangs
  const manyRowsHtml = `<html><table>${Array.from({ length: 2050 }, (_, i) => `<tr><td>R-${i}</td></tr>`).join('')}</table></html>`;
  const cappedRes = await extractFileText({ name: 'many-rows.xls', mimeType: 'application/vnd.ms-excel' }, bytes(manyRowsHtml), 20000);
  expect(cappedRes.kind).toBe('xlsx');
  expect(cappedRes.truncated).toBe(true);
  expect(cappedRes.text).toContain('R-0');

  const malformedHtml = '<html><table><tr><td>SAFE-VAL</td></tr><!-- unclosed comment ' + 'x'.repeat(2000);
  const malformedRes = await extractFileText({ name: 'malformed.xls', mimeType: 'application/vnd.ms-excel' }, bytes(malformedHtml), 2000);
  expect(malformedRes).toMatchObject({ kind: 'xlsx', truncated: false });
  expect(malformedRes.text).toContain('SAFE-VAL');

  // Zero SheetJS worker spawns for any markup .xls
  expect(workerConstructCalls).toHaveLength(0);

  // CSV with legacy xls MIME stays plain text
  const csv = await extractFileText({ name: 'report.csv', mimeType: 'application/vnd.ms-excel' }, bytes('col1,col2\nA,1'), 2000);
  expect(csv).toMatchObject({ kind: 'text', text: 'col1,col2\nA,1', truncated: false });
  expect(workerConstructCalls).toHaveLength(0);
});

it('enforces worker isolation, bounded sheetRows=2000, safe flags, sheet cap, and timeout for legacy .xls', async () => {
  const src = fs.readFileSync(path.resolve(__dirname, 'agentFileText.ts'), 'utf8');
  expect(src).not.toMatch(/^import\s+.*from\s+['"]xlsx['"]/m);
  expect(src).toContain('env: {}');
  expect(src).toContain('maxOldGenerationSizeMb: XLS_WORKER_MAX_OLD_GEN_MB');
  expect(src).toContain('sheetRows: rowsMax');
  expect(src).toContain('cellFormula: false');
  expect(src).toContain('cellHTML: false');
  expect(src).toContain('cellStyles: false');

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(Array.from({ length: 2005 }, (_, i) => [`ROW-${i}`])), 'Big');
  const bigXls = new Uint8Array(XLSX.write(wb, { type: 'buffer', bookType: 'xls' }));
  const res = await extractFileText({ name: 'big.xls', mimeType: 'application/vnd.ms-excel' }, bigXls, 20000);
  expect(res).toMatchObject({ kind: 'xlsx', truncated: true, sheets: ['Big'] });

  const manyWb = XLSX.utils.book_new();
  for (let i = 0; i < 101; i++) XLSX.utils.book_append_sheet(manyWb, XLSX.utils.aoa_to_sheet([[`S${i}`]]), `S${i}`);
  const manyXls = new Uint8Array(XLSX.write(manyWb, { type: 'buffer', bookType: 'xls' }));
  const manyRes = await extractFileText({ name: 'many.xls', mimeType: 'application/vnd.ms-excel' }, manyXls, 2000);
  expect(manyRes).toMatchObject({ kind: 'unsupported', text: '', truncated: false });
  expect(manyRes.reason).toContain('100');

  const timedOut = await parseLegacyXlsInWorker(bigXls, 2000, 1);
  expect(timedOut).toMatchObject({ kind: 'unreadable', text: '', truncated: false });
  expect(timedOut.reason).toContain('超时');
});

it('limits concurrent .xls worker executions to <= 2 and uses zero-copy Buffer view', async () => {
  const src = fs.readFileSync(path.resolve(__dirname, 'agentFileText.ts'), 'utf8');
  expect(src).toContain('Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)');
  expect(src).toContain('execArgv: []');

  workerConstructCalls.length = 0;
  activeWorkers = 0;
  maxActiveWorkers = 0;
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['K', 'V'], ['A', 1]]), 'S');
  const xlsBytes = new Uint8Array(XLSX.write(wb, { type: 'buffer', bookType: 'xls' }));

  const results = await Promise.all(
    Array.from({ length: 5 }, () => parseLegacyXlsInWorker(xlsBytes, 2000)),
  );
  expect(results).toHaveLength(5);
  for (const res of results) {
    expect(res).toMatchObject({ kind: 'xlsx', truncated: false, sheets: ['S'] });
  }
  expect(workerConstructCalls).toHaveLength(5);
  for (const call of workerConstructCalls) {
    expect(call.options.execArgv).toEqual([]);
  }
  expect(maxActiveWorkers).toBeGreaterThanOrEqual(1);
  expect(maxActiveWorkers).toBeLessThanOrEqual(2);
});

it('isolates PDF parsing inside a bounded worker with timeout, concurrency cap <= 2, and RangeError on out-of-range startPage (W158 P1-2)', async () => {
  const src = fs.readFileSync(path.resolve(__dirname, 'agentFileText.ts'), 'utf8');
  expect(src).not.toMatch(/^import\s+.*from\s+['"]pdf-parse['"]/m);
  expect(src).toContain('maxOldGenerationSizeMb: PDF_WORKER_MAX_OLD_GEN_MB');

  workerConstructCalls.length = 0;
  activeWorkers = 0;
  maxActiveWorkers = 0;
  const samplePdf = pdf('Worker PDF PO-2026-88');

  const single = await extractFileText({ name: 'po.pdf', mimeType: 'application/pdf' }, samplePdf, 4000);
  expect(single).toMatchObject({ kind: 'pdf', pages: 1, truncated: false, window: { start: 1, end: 1 } });
  expect(single.text).toContain('PO-2026-88');
  expect(workerConstructCalls).toHaveLength(1);
  expect(workerConstructCalls[0].options).toMatchObject({
    eval: true,
    execArgv: [],
    env: {},
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 },
  });

  // Out-of-range startPage propagates RangeError just like before
  await expect(extractFileText({ name: 'po.pdf', mimeType: 'application/pdf' }, samplePdf, 4000, 5)).rejects.toThrow(RangeError);

  // Hard timeout terminates worker cleanly and returns safe unreadable error
  const timedOut = await parsePdfInWorker(samplePdf, 4000, 1, 1);
  expect(timedOut).toMatchObject({ kind: 'unreadable', text: '', truncated: false });
  expect(timedOut.reason).toContain('超时');

  // Concurrency cap <= 2 across burst requests
  workerConstructCalls.length = 0;
  activeWorkers = 0;
  maxActiveWorkers = 0;
  const burst = await Promise.all(Array.from({ length: 5 }, () => parsePdfInWorker(samplePdf, 4000, 1)));
  expect(burst).toHaveLength(5);
  for (const res of burst) {
    expect(res.kind).toBe('pdf');
    expect(res.text).toContain('PO-2026-88');
  }
  expect(workerConstructCalls).toHaveLength(5);
  expect(maxActiveWorkers).toBeGreaterThanOrEqual(1);
  expect(maxActiveWorkers).toBeLessThanOrEqual(2);
});

it('unrefs the timeout timer created by parseLegacyXlsInWorker', async () => {
  const distinctiveTimeoutMs = 5123;
  const realSetTimeout = globalThis.setTimeout;
  const unrefSpies: Array<ReturnType<typeof vi.spyOn>> = [];
  const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: (...args: any[]) => void, delay?: number, ...args: any[]) => {
    const handle = realSetTimeout(fn, delay, ...args);
    if (delay === distinctiveTimeoutMs && handle && typeof handle === 'object' && 'unref' in handle && typeof handle.unref === 'function') {
      unrefSpies.push(vi.spyOn(handle, 'unref'));
    }
    return handle;
  }) as typeof setTimeout);
  try {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Col'], ['Val']]), 'Sheet1');
    const xlsBytes = new Uint8Array(XLSX.write(wb, { type: 'buffer', bookType: 'xls' }));
    const res = await parseLegacyXlsInWorker(xlsBytes, 2000, distinctiveTimeoutMs);
    expect(res).toMatchObject({ kind: 'xlsx', sheets: ['Sheet1'] });
    expect(unrefSpies).toHaveLength(1);
    expect(unrefSpies[0]).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

it('W4 Red Team P1-2: handles HTML colspan/rowspan, unquoted apostrophe attrs, </header> boundary, and SpreadsheetML MergeAcross + CDATA without double-decoding', async () => {
  const htmlXls = `<html><head><title>PO</title></head><body><header>Top</header><table>
    <tr><th colspan="2">Item</th><th>Qty</th></tr>
    <tr><td rowspan="2" title=Men's Coat>Wool Coat</td><td>Red</td><td>100</td></tr>
    <tr><td>Blue</td><td>200</td></tr>
  </table></body></html>`;
  const htmlRes = await extractFileText({ name: 'po.xls', mimeType: 'application/vnd.ms-excel' }, bytes(htmlXls), 4000);
  expect(htmlRes.kind).toBe('xlsx');
  expect(htmlRes.text).toContain('Item\t\tQty');
  expect(htmlRes.text).toContain('Wool Coat\tRed\t100');
  expect(htmlRes.text).toContain('Blue\t200');

  const xmlXls = `<?xml version="1.0"?><Workbook xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="PO"><Table>
    <Row><Cell ss:MergeAcross="1"><Data ss:Type="String"><![CDATA[A&amp;B]]></Data></Cell><Cell><Data ss:Type="Number">500</Data></Cell></Row>
  </Table></Worksheet></Workbook>`;
  const xmlRes = await extractFileText({ name: 'po-xml.xls', mimeType: 'application/vnd.ms-excel' }, bytes(xmlXls), 4000);
  expect(xmlRes.kind).toBe('xlsx');
  expect(xmlRes.text).toContain('A&amp;B\t\t500');
});
