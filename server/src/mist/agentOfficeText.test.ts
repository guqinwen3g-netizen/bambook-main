import JSZip from 'jszip';
import { expect, it } from 'vitest';
import { extractFileText } from './agentFileText';
import { parseSharedStrings, sheetRows, stripTagBlocks } from './agentOfficeText';

const zip = async (files: Record<string, string>) => { const z = new JSZip(); for (const [k, v] of Object.entries(files)) z.file(k, v); return new Uint8Array(await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })); };
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

it('reads Word paragraphs and tables, keeping cells on one row', async () => {
  const doc = `<w:document ${W}><w:body>
    <w:p><w:pPr><w:tabs/></w:pPr><w:r><w:t>采购合同 PO-2026-00012</w:t></w:r></w:p>
    <w:p><w:r><w:t xml:space="preserve">交期：</w:t></w:r><w:r><w:t>2026-12-01 &amp; 分批</w:t></w:r></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>款号</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>数量</w:t></w:r></w:p></w:tc></w:tr>
    <w:tr><w:tc><w:p><w:r><w:t>CW-201</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>1200</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
  </w:body></w:document>`;
  const r = await extractFileText({ name: '合同.docx', mimeType: 'application/octet-stream' }, await zip({ 'word/document.xml': doc }), 2000);
  expect(r.kind).toBe('docx');
  expect(r.text).toBe('采购合同 PO-2026-00012\n交期：2026-12-01 & 分批\n款号\t数量\nCW-201\t1200');
});

it('reads Excel sheets with shared strings, dates as dates, and skips hidden sheets', async () => {
  const files = {
    'xl/workbook.xml': '<workbook><sheets><sheet name="装箱单" sheetId="1" r:id="rId1"/><sheet name="隐藏" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>箱号</t></si><si><r><t>交</t></r><r><t>期</t></r><rPh><t>こう</t></rPh></si><si><t>Cedar &amp; Crown</t></si></sst>',
    'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="yyyy/m/d"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2"><v>12</v></c><c r="B2" t="s"><v>2</v></c><c r="C2" s="1"><v>46357</v></c></row><row r="3"/></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>不应出现</t></is></c></row></sheetData></worksheet>',
  };
  const r = await extractFileText({ name: 'PL.xlsx', mimeType: '' }, await zip(files), 2000);
  expect(r.kind).toBe('xlsx');
  expect(r.sheets).toEqual(['装箱单']);
  expect(r.text).toContain('## 表格结构摘要（共 1 个工作表）');
  expect(r.text).toContain('- 装箱单：2 行 × 3 列 | 表头：箱号 / 交期');
  expect(r.text).toContain('## 工作表：装箱单\n箱号\t\t交期\n12\tCedar & Crown\t2026-12-01');
  const small = await extractFileText({ name: 'PL.xlsx', mimeType: '' }, await zip(files), 250);
  expect(small.truncated).toBe(false);
});

it('marks long sheets truncated and reads slides in order', async () => {
  const rows = Array.from({ length: 400 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="inlineStr"><is><t>第${i + 1}行 SO-G-2026-0${i}</t></is></c></row>`).join('');
  const book = await zip({ 'xl/workbook.xml': '<workbook><sheets><sheet name="S" r:id="rId1"/></sheets></workbook>', 'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>', 'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${rows}</sheetData></worksheet>` });
  const r = await extractFileText({ name: 'a.xlsx', mimeType: '' }, book, 500);
  expect(r).toMatchObject({ kind: 'xlsx', truncated: true });
  expect(r.text.length).toBeLessThanOrEqual(500);
  const deck = await zip({ 'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId r:id="s2"/><p:sldId r:id="s10"/></p:sldIdLst></p:presentation>', 'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="s2" Target="slides/slide2.xml"/><Relationship Id="s10" Target="slides/slide10.xml"/></Relationships>', 'ppt/slides/slide10.xml': '<p:sld><a:p><a:r><a:t>报价汇总</a:t></a:r></a:p></p:sld>', 'ppt/slides/slide2.xml': '<p:sld><a:p><a:r><a:t>面料</a:t></a:r><a:r><a:t>说明</a:t></a:r></a:p></p:sld>' });
  expect(await extractFileText({ name: 'deck.pptx', mimeType: '' }, deck, 2000)).toMatchObject({ kind: 'pptx', pages: 2, text: '## 第 1 页\n面料说明\n\n## 第 2 页\n报价汇总' });
});

it('refuses archives whose entries claim more than the decompression budget, and broken archives', async () => {
  const big = await zip({ 'word/document.xml': `<w:document ${W}><w:body><w:p><w:r><w:t>${'A'.repeat(31 * 1024 * 1024)}</w:t></w:r></w:p></w:body></w:document>` });
  expect(await extractFileText({ name: 'bomb.docx', mimeType: '' }, big, 500)).toMatchObject({ kind: 'unreadable', reason: expect.stringContaining('过大') });
  expect(await extractFileText({ name: 'x.docx', mimeType: '' }, new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]), 500)).toMatchObject({ kind: 'unreadable' });
  expect(await extractFileText({ name: 'empty.docx', mimeType: '' }, await zip({ 'other.xml': '<x/>' }), 500)).toMatchObject({ kind: 'unreadable' });
});

it('reads explicit numeric Excel dates and preserves the beginning of an overlong first row',async()=>{
 const base={'xl/workbook.xml':'<workbook><sheets><sheet name="交期" r:id="r1"/></sheets></workbook>','xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>','xl/styles.xml':'<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>'};
 const file={name:'PL.xlsx',mimeType:''};
 expect((await extractFileText(file,await zip({...base,'xl/worksheets/sheet1.xml':'<worksheet><row><c r="A1" t="n" s="1"><v>46357</v></c></row></worksheet>'}),200)).text).toContain('2026-12-01');
 const r=await extractFileText(file,await zip({...base,'xl/worksheets/sheet1.xml':`<worksheet><row><c r="A1" t="inlineStr"><is><t>耐磨须达到 50000 次。${'内容'.repeat(1000)}</t></is></c></row></worksheet>`}),200);
 expect(r).toMatchObject({truncated:true});expect(r.text).toContain('50000');expect(r.text).not.toContain('（空）');expect(r.text.length).toBeLessThanOrEqual(200);
});
it('uses the presentation order and ignores slides not referenced by the presentation',async()=>{
 const r=await extractFileText({name:'deck.pptx',mimeType:''},await zip({
  'ppt/presentation.xml':'<p:presentation><p:sldIdLst><p:sldId id="1" r:id="second"/><p:sldId id="2" r:id="first"/></p:sldIdLst></p:presentation>',
  'ppt/_rels/presentation.xml.rels':'<Relationships><Relationship Id="first" Target="slides/slide2.xml"/><Relationship Id="second" Target="slides/slide10.xml"/></Relationships>',
  'ppt/slides/slide2.xml':'<p:sld><a:p><a:r><a:t xml:space="preserve">最终报价</a:t></a:r></a:p></p:sld>',
  'ppt/slides/slide10.xml':'<p:sld><a:p><a:r><a:t>质量要求</a:t></a:r></a:p></p:sld>',
  'ppt/slides/slide99.xml':'<p:sld><a:p><a:r><a:t>已删除的旧报价</a:t></a:r></a:p></p:sld>',
 }),2000);
 expect(r).toMatchObject({kind:'pptx',pages:2,text:'## 第 1 页\n质量要求\n\n## 第 2 页\n最终报价',truncated:false});
});
it('does not call a missing or external worksheet a complete empty workbook',async()=>{
 for(const rel of ['','<Relationship Id="r1" Target="https://example.invalid/sheet.xml" TargetMode="External"/>']){
  const r=await extractFileText({name:'missing.xlsx',mimeType:''},await zip({'xl/workbook.xml':'<workbook><sheets><sheet name="客户要求" r:id="r1"/></sheets></workbook>','xl/_rels/workbook.xml.rels':`<Relationships>${rel}</Relationships>`}),200);
  expect(r).toMatchObject({kind:'unreadable',text:''});
 }
});

it('rejects a ZIP bomb even when uncompressedSize headers are forged to a tiny value', async () => {
  const realBomb = await zip({ 'word/document.xml': `<w:document ${W}><w:body><w:p><w:r><w:t>${'A'.repeat(31 * 1024 * 1024)}</w:t></w:r></w:p></w:body></w:document>` });
  const forged = new Uint8Array(realBomb);
  const view = new DataView(forged.buffer, forged.byteOffset, forged.byteLength);
  let patchedHeaders = 0;
  for (let i = 0; i <= forged.length - 30; i++) {
    // Local file header signature 0x04034b50: uncompressed size at offset +22
    if (view.getUint32(i, true) === 0x04034b50) {
      view.setUint32(i + 22, 16, true);
      patchedHeaders++;
    }
    // Central directory header signature 0x02014b50: uncompressed size at offset +24
    if (i <= forged.length - 46 && view.getUint32(i, true) === 0x02014b50) {
      view.setUint32(i + 24, 16, true);
      patchedHeaders++;
    }
  }
  expect(patchedHeaders).toBeGreaterThanOrEqual(2);
  const loaded = await JSZip.loadAsync(forged);
  expect((loaded.file('word/document.xml') as any)._data.uncompressedSize).toBe(16);
  const result = await extractFileText({ name: 'forged-bomb.docx', mimeType: '' }, forged, 500);
  expect(result).toMatchObject({ kind: 'unreadable', reason: expect.stringContaining('过大') });
});

it('rejects ZIP archives with excessive entry counts (W158 P1-3)', async () => {
  const z = new JSZip();
  z.file('word/document.xml', `<w:document ${W}><w:body><w:p><w:r><w:t>ok</w:t></w:r></w:p></w:body></w:document>`);
  for (let i = 0; i < 5_001; i++) z.file(`dummy/${i}.txt`, '');
  const bytes = new Uint8Array(await z.generateAsync({ type: 'uint8array', compression: 'STORE' }));
  const r = await extractFileText({ name: 'many.docx', mimeType: '' }, bytes, 500);
  expect(r).toMatchObject({ kind: 'unreadable', text: '', reason: expect.stringContaining('过多') });
});

it('rejects oversized sharedStrings tables by entry count and per-entry length (W158 P1-3)', async () => {
  const tooManySi = `<sst>${'<si><t>a</t></si>'.repeat(100_001)}</sst>`;
  expect(() => parseSharedStrings(tooManySi)).toThrow();

  const tooLongItem = `<sst><si><t>${'X'.repeat(100_001)}</t></si></sst>`;
  expect(() => parseSharedStrings(tooLongItem)).toThrow();

  const book = await zip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="S" r:id="r1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': tooLongItem,
    'xl/worksheets/sheet1.xml': '<worksheet><row><c r="A1" t="s"><v>0</v></c></row></worksheet>',
  });
  const r = await extractFileText({ name: 'huge-shared.xlsx', mimeType: '' }, book, 500);
  expect(r).toMatchObject({ kind: 'unreadable', text: '', reason: expect.stringContaining('共享字符串') });
});

it('scans massive unclosed <c> and <rPh> tags in linear time without backtracking (W158 P1-3)', () => {
  const unclosedCells = `<worksheet><sheetData><row r="1">${'<c r="A1">'.repeat(50_000)}</row></sheetData></worksheet>`;
  const t0 = performance.now();
  expect(sheetRows(unclosedCells, [], new Set(), false, 1000)).toEqual({ lines: [], truncated: false });
  expect(performance.now() - t0).toBeLessThan(500);

  const unclosedCellsWithTail = `<worksheet><sheetData><row r="1">${'<c r="A1">'.repeat(50_000)}<v>1</v></c></row></sheetData></worksheet>`;
  const t1 = performance.now();
  sheetRows(unclosedCellsWithTail, [], new Set(), false, 1000);
  expect(performance.now() - t1).toBeLessThan(500);

  const unclosedRph = `<si><t>前缀</t>${'<rPh>'.repeat(50_000)}<t>尾部</t></si>`;
  const t2 = performance.now();
  const stripped = stripTagBlocks(unclosedRph, 'rPh');
  expect(stripped).toBe('<si><t>前缀</t>');
  expect(performance.now() - t2).toBeLessThan(500);

  const validRph = '<si><t>交</t><rPh><t>こう</t></rPh><t>期</t></si>';
  expect(parseSharedStrings(`<sst>${validRph}</sst>`)).toEqual(['交期']);
});

it('handles 20,000 unclosed tags across .rels, docx, styles, workbook, and presentation in <100ms each (W158 RedTeam BLOCKER)', async () => {
  const N = 20_000;
  const cases: Array<{ label: string; kind: 'docx' | 'xlsx' | 'pptx'; files: Record<string, string> }> = [
    {
      label: 'docx <w:p',
      kind: 'docx',
      files: { 'word/document.xml': '<w:document><w:body>' + '<w:p '.repeat(N) },
    },
    {
      label: 'xlsx .rels <Relationship',
      kind: 'xlsx',
      files: {
        'xl/workbook.xml': '<workbook><sheets><sheet name="S" r:id="r1"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships>' + '<Relationship '.repeat(N),
      },
    },
    {
      label: 'xlsx styles <numFmt',
      kind: 'xlsx',
      files: {
        'xl/workbook.xml': '<workbook><sheets><sheet name="S" r:id="r1"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
        'xl/styles.xml': '<styleSheet>' + '<numFmt '.repeat(N),
        'xl/worksheets/sheet1.xml': '<worksheet><sheetData/></worksheet>',
      },
    },
    {
      label: 'xlsx styles <xf',
      kind: 'xlsx',
      files: {
        'xl/workbook.xml': '<workbook><sheets><sheet name="S" r:id="r1"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
        'xl/styles.xml': '<styleSheet><cellXfs>' + '<xf '.repeat(N) + '</cellXfs></styleSheet>',
        'xl/worksheets/sheet1.xml': '<worksheet><sheetData/></worksheet>',
      },
    },
    {
      label: 'xlsx workbook <workbookPr',
      kind: 'xlsx',
      files: {
        'xl/workbook.xml': '<workbook>' + '<workbookPr '.repeat(N),
        'xl/_rels/workbook.xml.rels': '<Relationships/>',
      },
    },
    {
      label: 'xlsx workbook <sheet',
      kind: 'xlsx',
      files: {
        'xl/workbook.xml': '<workbook><sheets>' + '<sheet '.repeat(N),
        'xl/_rels/workbook.xml.rels': '<Relationships/>',
      },
    },
    {
      label: 'pptx presentation <p:sldId',
      kind: 'pptx',
      files: {
        'ppt/presentation.xml': '<p:presentation><p:sldIdLst>' + '<p:sldId '.repeat(N),
        'ppt/_rels/presentation.xml.rels': '<Relationships/>',
      },
    },
  ];
  const { extractOfficeText } = await import('./agentOfficeText');
  for (const tc of cases) {
    const archive = await zip(tc.files);
    const t0 = performance.now();
    await extractOfficeText(tc.kind, archive, 2000);
    const elapsed = performance.now() - t0;
    console.log(`[ReDoS check] ${tc.label}: ${elapsed.toFixed(2)}ms`);
    expect(elapsed, `${tc.label} took ${elapsed.toFixed(2)}ms`).toBeLessThan(100);
  }
});

it('handles 20,000 unclosed "[" in custom numFmt formatCode in <100ms and caches by numFmtId (W159)', async () => {
  const { extractOfficeText } = await import('./agentOfficeText');
  const evilFormat = '['.repeat(20_000);
  const styles =
    '<styleSheet>' +
    '<numFmts>' +
    `<numFmt numFmtId="164" formatCode="${evilFormat}"/>` +
    '<numFmt numFmtId="165" formatCode="[Red]yyyy-mm-dd"/>' +
    '<numFmt numFmtId="166" formatCode="[$-409]0.00"/>' +
    '<numFmt numFmtId="167" formatCode="&quot;ymd&quot;0.00"/>' +
    '</numFmts>' +
    '<cellXfs>' +
    '<xf numFmtId="164"/>'.repeat(200) +
    '<xf numFmtId="165"/>' +
    '<xf numFmtId="166"/>' +
    '<xf numFmtId="167"/>' +
    '</cellXfs>' +
    '</styleSheet>';
  const archive = await zip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="S" r:id="r1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/styles.xml': styles,
    'xl/worksheets/sheet1.xml':
      '<worksheet><sheetData><row r="1">' +
      '<c r="A1" t="n" s="0"><v>46357</v></c>' +
      '<c r="B1" t="n" s="200"><v>46357</v></c>' +
      '<c r="C1" t="n" s="201"><v>46357</v></c>' +
      '<c r="D1" t="n" s="202"><v>46357</v></c>' +
      '</row></sheetData></worksheet>',
  });
  const t0 = performance.now();
  const result = await extractOfficeText('xlsx', archive, 2000);
  const elapsed = performance.now() - t0;
  console.log(`[ReDoS check] xlsx numFmt 20k '[' x200 xf: ${elapsed.toFixed(2)}ms`);
  expect(elapsed).toBeLessThan(100);
  expect(result.text).toContain('## 工作表：S\n46357\t2026-12-01\t46357\t46357');
});

it('stops reading later PPTX slides once accumulated text reaches limit (W163)', async () => {
  const { extractOfficeText } = await import('./agentOfficeText');
  // slide2.xml is intentionally absent from the archive; if pptxText kept iterating past slide 1 it would throw and return unreadable.
  const deck = await zip({
    'ppt/presentation.xml':
      '<p:presentation><p:sldIdLst>' +
      '<p:sldId id="1" r:id="r1"/>' +
      '<p:sldId id="2" r:id="r2"/>' +
      '<p:sldId id="3" r:id="r3"/>' +
      '</p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels':
      '<Relationships>' +
      '<Relationship Id="r1" Target="slides/slide1.xml"/>' +
      '<Relationship Id="r2" Target="slides/slide2.xml"/>' +
      '<Relationship Id="r3" Target="slides/slide3.xml"/>' +
      '</Relationships>',
    'ppt/slides/slide1.xml': `<p:sld><a:p><a:r><a:t>${'甲'.repeat(240)}</a:t></a:r></a:p></p:sld>`,
  });
  const res = await extractOfficeText('pptx', deck, 200);
  expect(res.unreadable).toBeUndefined();
  expect(res.truncated).toBe(true);
  expect(res.pages).toBe(3);
  expect(res.text).toContain('## 第 1 页');

  const extracted = await extractFileText({ name: 'deck.pptx', mimeType: '' }, deck, 200);
  expect(extracted).toMatchObject({ kind: 'pptx', truncated: true, pages: 3 });
  expect(extracted.text.length).toBeLessThanOrEqual(200);

  // A single slide that fits exactly within limit must not be falsely flagged as truncated.
  const exactSlide = await zip({
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId id="1" r:id="r1"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>',
    'ppt/slides/slide1.xml': `<p:sld><a:p><a:r><a:t>${'乙'.repeat(191)}</a:t></a:r></a:p></p:sld>`,
  });
  // "## 第 1 页\n" (9 chars) + 191 chars = 200 chars exactly.
  const exactRes = await extractOfficeText('pptx', exactSlide, 200);
  expect(exactRes.text.length).toBe(200);
  expect(exactRes.truncated).toBe(false);
});

it('supports valid XML 1.0 single-quoted attributes and matches the opening quote (W169)', async () => {
  const files = {
    'xl/workbook.xml':
      `<workbook><sheets>` +
      `<sheet data-name="ignored" name='客户 "A" 表' sheetId='1' r:id='rId1'/>` +
      `<sheet name="隐藏'表" sheetId="2" state='hidden' r:id="rId2"/>` +
      `</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels':
      `<Relationships>` +
      `<Relationship Id='rId1' Target='worksheets/sheet1.xml'/>` +
      `<Relationship Id='rId2' Target='worksheets/sheet2.xml'/>` +
      `</Relationships>`,
    'xl/sharedStrings.xml': `<sst><si><t>品名</t></si><si><t>含&apos;单&quot;双引号</t></si></sst>`,
    'xl/styles.xml':
      `<styleSheet>` +
      `<numFmts><numFmt numFmtId='164' formatCode='yyyy/mm/dd'/></numFmts>` +
      `<cellXfs><xf numFmtId='0'/><xf numFmtId='164'/></cellXfs>` +
      `</styleSheet>`,
    'xl/worksheets/sheet1.xml':
      `<worksheet><sheetData>` +
      `<row r='1'><c r='A1' t='s'><v>0</v></c><c r='B1' t='s'><v>1</v></c></row>` +
      `<row r='2'><c r='A2' s='1'><v>46357</v></c><c r='B2' t='inlineStr'><is><t>ok</t></is></c></row>` +
      `</sheetData></worksheet>`,
    'xl/worksheets/sheet2.xml':
      `<worksheet><sheetData><row r='1'><c r='A1' t='inlineStr'><is><t>不应出现</t></is></c></row></sheetData></worksheet>`,
  };
  const r = await extractFileText({ name: 'single-quote.xlsx', mimeType: '' }, await zip(files), 2000);
  expect(r.kind).toBe('xlsx');
  expect(r.sheets).toEqual(['客户 "A" 表']);
  expect(r.text).toContain('## 表格结构摘要（共 1 个工作表）');
  expect(r.text).toContain('## 工作表：客户 "A" 表\n品名\t含\'单"双引号\n2026-12-01\tok');

  // Red-team adversarial cases: attribute-like text inside quoted values must never hijack subsequent attributes,
  // and whitespace around '=' (e.g. name = 'v') must parse cleanly.
  const adversarialFiles = {
    'xl/workbook.xml':
      `<workbook><sheets>` +
      `<sheet name="报告 state='hidden' r:id='rId2'" sheetId="1" r:id="rId1"/>` +
      `<sheet name = '表 r:id="rId1"' sheetId = '2' r:id = 'rId2'/>` +
      `</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels':
      `<Relationships>` +
      `<Relationship Id = 'rId1' Target = 'worksheets/sheet1.xml'/>` +
      `<Relationship Id="rId2" Target="worksheets/sheet2.xml"/>` +
      `</Relationships>`,
    'xl/styles.xml':
      `<styleSheet>` +
      `<numFmts><numFmt numFmtId = '164' formatCode = 'yyyy-mm-dd'/></numFmts>` +
      `<cellXfs><xf numFmtId = '164'/></cellXfs>` +
      `</styleSheet>`,
    'xl/worksheets/sheet1.xml':
      `<worksheet><sheetData><row r = '1'><c r = 'A1' t = 'inlineStr'><is><t>来自Sheet1</t></is></c><c r = 'B1' s = '0'><v>46357</v></c></row></sheetData></worksheet>`,
    'xl/worksheets/sheet2.xml':
      `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>来自Sheet2</t></is></c></row></sheetData></worksheet>`,
  };
  const adv = await extractFileText({ name: 'adv-attrs.xlsx', mimeType: '' }, await zip(adversarialFiles), 2000);
  expect(adv.kind).toBe('xlsx');
  expect(adv.sheets).toEqual([`报告 state='hidden' r:id='rId2'`, `表 r:id="rId1"`]);
  expect(adv.text).toContain('## 表格结构摘要（共 2 个工作表）');
  expect(adv.text).toContain(
    `## 工作表：报告 state='hidden' r:id='rId2'\n来自Sheet1\t2026-12-01\n\n## 工作表：表 r:id="rId1"\n来自Sheet2`,
  );
});

it('W7-B1 P1-8: prepends structured sheetSummary with counts, header preview, and SHEETS_MAX/COLUMNS_MAX truncation warnings', async () => {
  // Exceeds COLUMNS_MAX (60) -> explicit column truncation warning & truncated=true
  const wideFiles = {
    'xl/workbook.xml': '<workbook><sheets><sheet name="宽表PO" sheetId="1" r:id="r1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>款号</t></is></c><c r="B1" t="inlineStr"><is><t>品名</t></is></c><c r="BJ1" t="inlineStr"><is><t>超宽列</t></is></c></row>' +
      '<row r="2"><c r="A2" t="inlineStr"><is><t>ST-100</t></is></c><c r="B2" t="inlineStr"><is><t>全棉斜纹</t></is></c></row>' +
      '</sheetData></worksheet>',
  };
  const wide = await extractFileText({ name: 'wide.xlsx', mimeType: '' }, await zip(wideFiles), 16000);
  expect(wide.kind).toBe('xlsx');
  expect(wide.truncated).toBe(true);
  expect(wide.text).toContain('## 表格结构摘要（共 1 个工作表）');
  expect(wide.text).toContain('宽表PO：2 行 × 62 列（超过 60 列，右侧列已截断） | 表头：款号 / 品名');

  // Exceeds SHEETS_MAX (20) -> explicit sheet truncation warning & truncated=true
  const sheetEntries = Array.from({ length: 22 }, (_, i) => `<sheet name="S${i + 1}" sheetId="${i + 1}" r:id="r${i + 1}"/>`).join('');
  const relEntries = Array.from({ length: 22 }, (_, i) => `<Relationship Id="r${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('');
  const manyFiles: Record<string, string> = {
    'xl/workbook.xml': `<workbook><sheets>${sheetEntries}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships>${relEntries}</Relationships>`,
  };
  for (let i = 0; i < 22; i++) {
    manyFiles[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>V${i + 1}</t></is></c></row></sheetData></worksheet>`;
  }
  const many = await extractFileText({ name: 'many.xlsx', mimeType: '' }, await zip(manyFiles), 16000);
  expect(many.truncated).toBe(true);
  expect(many.text).toContain('共 22 个工作表，仅提取前 20 个，其余已省略');

  // W7-B1 RT P2-2 & P2-3: Hostile column ref r="ZZZZZZZZZZZ1" never overflows to Infinity & newline in sheet name is sanitized
  const hostileFiles: Record<string, string> = {
    'xl/workbook.xml': '<workbook><sheets><sheet name="恶&#10;意表" sheetId="1" r:id="r1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>款号</t></is></c><c r="ZZZZZZZZZZZ1" t="inlineStr"><is><t>溢出</t></is></c></row>' +
      '</sheetData></worksheet>',
  };
  const hostile = await extractFileText({ name: 'hostile.xlsx', mimeType: '' }, await zip(hostileFiles), 16000);
  expect(hostile.truncated).toBe(true);
  expect(hostile.text).not.toContain('Infinity');
  expect(hostile.text).toContain('- 恶 意表：1 行 × 61 列（超过 60 列，右侧列已截断）');
});
