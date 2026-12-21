import { describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { createOrderGovernance } from '../../../../server/src/shared/mistOrderGovernance';
import {
  buildOrderImportTemplateWorkbook,
  decodeCsvBytes,
  ORDER_TEMPLATE_HEADERS,
  parseOrderImportRows,
  parseSpreadsheetDate,
  parseSpreadsheetMatrix,
  parseSpreadsheetNumber,
  parseSpreadsheetWorkbook,
  readBrowserSpreadsheetFile,
  utf8ByteLength,
  assertSpreadsheetTextWithinLimit,
  MAX_SPREADSHEET_FILE_BYTES,
  type OrderImportContext,
} from './orderExcelImport';
import type { MistMemberOption } from './members';

function makeFixture() {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `ord-imp-${++seq}`,
    actorId: 'u-sales-1',
    actorName: '林晓',
    now: '2026-10-15T02:00:00.000Z',
    members: [
      { id: 'u-sales-1', name: '林晓', active: true, groups: ['garment', 'fabric'] },
      { id: 'u-sales-2', name: '陈明', active: true, groups: ['fabric'] },
    ],
  };
  const state: MistState = createMistState(ctx, 'empty');
  state.customers = [
    {
      id: 'cust-1',
      code: 'C-001',
      name: '示例客户A',
      country: '美国',
      city: '纽约',
      industry: '服装品牌',
      owner: '林晓',
      ownerId: 'u-sales-1',
      grade: 'A',
      currency: 'EUR',
      terms: 'T/T 30% 定金，70% 出货前',
      incoterm: 'FOB 上海',
      categories: '成衣',
      creditLimit: 50000,
      since: '2025-01-01',
    },
    {
      id: 'cust-2',
      code: 'C-002',
      name: '示例客户B',
      country: '中国',
      city: '上海',
      industry: '服装品牌',
      owner: '陈明',
      ownerId: 'u-sales-2',
      grade: 'B',
      currency: 'CNY',
      terms: '月结 30 天',
      incoterm: '',
      categories: '面料',
      creditLimit: 20000,
      since: '2025-02-01',
    },
    {
      id: 'cust-archived',
      code: 'C-999',
      name: '已归档客户',
      country: '美国',
      city: '洛杉矶',
      industry: '服装品牌',
      owner: '林晓',
      ownerId: 'u-sales-1',
      grade: 'C',
      currency: 'USD',
      terms: 'T/T',
      incoterm: 'FOB',
      categories: '成衣',
      creditLimit: 0,
      since: '2024-01-01',
    },
    {
      id: 'cust-frozen',
      code: 'C-888',
      name: '冻结客户',
      country: '英国',
      city: '伦敦',
      industry: '服装品牌',
      owner: '林晓',
      ownerId: 'u-sales-1',
      grade: 'C',
      currency: 'GBP',
      terms: 'T/T',
      incoterm: 'FOB',
      categories: '成衣',
      creditLimit: 0,
      since: '2024-01-01',
    },
  ];
  state.market.relations = [
    {
      id: 'rel-arch',
      kind: 'customer',
      customerId: 'cust-archived',
      name: '已归档客户',
      status: 'archived',
      updatedAt: ctx.now,
    } as any,
    {
      id: 'rel-frozen',
      kind: 'customer',
      customerId: 'cust-frozen',
      supplierId: '',
      name: '冻结客户',
      status: 'active',
      hold: { reason: '超期未回款', at: ctx.now, actor: '财务' },
      updatedAt: ctx.now,
    } as any,
  ];
  state.orders = [
    {
      id: 'existing-order-1',
      code: 'SO-G-2026-001',
      type: 'garment',
      customerId: 'cust-1',
      customer: '示例客户A',
      season: 'AW26',
      lines: 1,
      qty: 100,
      amount: 1000,
      currency: 'USD',
      due: '2026-12-01',
      progress: 0,
      state: '订单草稿',
      tone: 'neutral',
      owner: '林晓',
      ownerId: 'u-sales-1',
      img: 'coat',
      checklist: [],
      handoffAt: null,
      createdAt: ctx.now,
      updatedAt: ctx.now,
      governance: createOrderGovernance(ctx, { kind: 'external', poNumber: 'PO-EXIST-001' }),
    },
  ];
  const members: MistMemberOption[] = [
    { id: 'u-sales-1', name: '林晓', groups: ['garment', 'fabric'], owner: true },
    { id: 'u-sales-2', name: '陈明', groups: ['fabric'], owner: false },
  ];
  const importCtx: OrderImportContext = {
    state,
    members,
    defaultOwnerId: 'u-sales-1',
    defaultType: 'garment',
  };
  return { ctx, state, members, importCtx };
}

describe('orderExcelImport 纯解析与确定性校验', () => {
  it('generates a round-trippable .xlsx template that parses into valid order.create payloads', async () => {
    const { ctx, state, importCtx } = makeFixture();
    const bytes = await buildOrderImportTemplateWorkbook({ defaultType: 'garment' });
    const matrix = await parseSpreadsheetMatrix(bytes, '订单批量导入模板.xlsx');
    const parsed = parseOrderImportRows(matrix, importCtx);

    expect(parsed.fatalError).toBe('');
    expect(parsed.rows).toHaveLength(3);
    expect(parsed.groups).toHaveLength(2);
    expect(parsed.validGroups).toHaveLength(2);
    expect(parsed.invalidGroups).toHaveLength(0);

    // 第一笔 PO-DEMO-001 合并 2 行条目
    const g1 = parsed.groups[0];
    expect(g1.poNumber).toBe('PO-DEMO-001');
    expect(g1.lineCount).toBe(2);
    expect(g1.currency).toBe('USD');
    expect(g1.tradeScope).toBe('export');
    expect(g1.ownerId).toBe('u-sales-1');
    expect(g1.totalAmount).toBe(500 * 18.5 + 300 * 22);
    expect(g1.payload?.governance?.incoterm).toBe('FOB');
    expect(g1.payload?.governance?.deliveryPlace).toBe('上海');

    // 第二笔 PO-DEMO-002 内销自动 CNY 且跳过出口术语和英文品名
    const g2 = parsed.groups[1];
    expect(g2.poNumber).toBe('PO-DEMO-002');
    expect(g2.tradeScope).toBe('domestic');
    expect(g2.currency).toBe('CNY');
    expect(g2.payload?.tradeScope).toBe('domestic');
    expect(g2.payload?.governance?.incoterm).toBe('');
    expect(g2.payload?.lines[0].nameEn).toBeUndefined();

    // 真实通过服务端 applyMistCommand('order.create') 校验并写入
    let nextState = state;
    for (const g of parsed.validGroups) {
      const res = applyMistCommand(nextState, { type: 'order.create', payload: g.payload! }, ctx);
      expect(res.result.orderId).toBeTruthy();
      nextState = res.state;
    }
    expect(nextState.orders).toHaveLength(3);
  });

  it('supports CSV parsing, customer code/normalized matching, owner lookup, domestic auto-CNY warning, and duplicate PO warning', async () => {
    const { importCtx } = makeFixture();
    const csv = [
      ORDER_TEMPLATE_HEADERS.join(','),
      'C-001,PO-EXIST-001,面料,外贸出口,SS27,,2026/10/18,2026-12-30,精纺斜纹,Worsted Twill,FAB-01,"1,250.5",米,36.25,2026-12-20,"Line 1, Batch A",陈明',
      '示例 客户 A,PO-EXIST-001,,外贸出口,,,2026-10-18,,弹力斜纹,Stretch Twill,FAB-02,500,,40.00,,Line 2,',
      '示例客户B,PO-DOM-01,成衣,国内贸易,AW26,USD,,2026-12-10,内销夹克,Ignored En,JK-01,100,件,280,,,',
    ].join('\r\n');

    const matrix = await parseSpreadsheetMatrix(csv, 'orders.csv');
    const parsed = parseOrderImportRows(matrix, importCtx);

    expect(parsed.fatalError).toBe('');
    expect(parsed.validGroups).toHaveLength(2);

    const g1 = parsed.groups[0];
    expect(g1.customerId).toBe('cust-1');
    expect(g1.type).toBe('fabric');
    expect(g1.currency).toBe('EUR'); // 继承客户默认币种 EUR
    expect(g1.ownerId).toBe('u-sales-2'); // 继承首行负责人陈明
    expect(g1.lineCount).toBe(2);
    expect(g1.payload?.lines[1].unit).toBe('米'); // 面料缺省单位为米
    expect(g1.duplicatePoOrderCodes).toEqual(['SO-G-2026-001']);
    expect(g1.duplicatePoOrders).toEqual([
      { id: 'existing-order-1', code: 'SO-G-2026-001', type: 'garment', status: 'draft' },
    ]);
    expect(g1.warnings.some(w => w.includes('重复 PO 提醒'))).toBe(true);

    const g2 = parsed.groups[1];
    expect(g2.tradeScope).toBe('domestic');
    expect(g2.currency).toBe('CNY');
    expect(g2.warnings.some(w => w.includes('自动调整为 CNY'))).toBe(true);
    expect(g2.payload?.lines[0].nameEn).toBeUndefined();
  });

  it('catches deterministic validation errors per row and isolates invalid groups from valid ones', () => {
    const { importCtx } = makeFixture();
    const matrix: unknown[][] = [
      [...ORDER_TEMPLATE_HEADERS],
      ['C-001', 'PO-OK-1', '成衣', '外贸出口', 'AW26', 'USD', '', '2026-12-15', '正常款', '', 'OK-1', 100, '件', 20, '', '', ''],
      ['未知客户', 'PO-BAD-1', '成衣', '外贸出口', 'AW26', 'USD', '', '2026-02-30', '', '', '', -5, '件', -1, 'invalid', '', '不存在成员'],
      ['已归档客户', 'PO-ARCH-1', '成衣', '外贸出口', 'AW26', 'USD', '', '2026-12-15', '归档客户款', '', 'A-1', 10, '件', 10, '', '', ''],
      ['冻结客户', 'PO-HOLD-1', '成衣', '外贸出口', 'AW26', 'USD', '', '2026-12-15', '冻结客户款', '', 'H-1', 10, '件', 10, '', '', ''],
      // 同 PO 冲突测试（业务板块、贸易类型、季节、负责人均以可读中文展示）
      ['C-001', 'PO-CONFLICT', '成衣', '外贸出口', 'AW26', 'USD', '', '2026-12-15', '款1', '', 'C-1', 10, '件', 10, '', '', '林晓'],
      ['C-001', 'PO-CONFLICT', '面料', '国内贸易', 'SS27', 'CNY', '', '2026-12-20', '款2', '', 'C-2', 10, '米', 10, '', '', '陈明'],
    ];

    const parsed = parseOrderImportRows(matrix, importCtx);
    expect(parsed.fatalError).toBe('');
    expect(parsed.validGroups).toHaveLength(1);
    expect(parsed.validGroups[0].poNumber).toBe('PO-OK-1');
    expect(parsed.invalidGroups).toHaveLength(4);

    const bad = parsed.groups.find(g => g.poNumber === 'PO-BAD-1')!;
    expect(bad.errors.join(' | ')).toContain('未找到客户');
    expect(bad.errors.join(' | ')).toContain('不是有效的日历日期');
    expect(bad.errors.join(' | ')).toContain('缺少品名');
    expect(bad.errors.join(' | ')).toContain('缺少款号/品号');
    expect(bad.errors.join(' | ')).toContain('数量必须大于 0');
    expect(bad.errors.join(' | ')).toContain('单价不能为负数');
    expect(bad.errors.join(' | ')).toContain('未找到负责人');

    const arch = parsed.groups.find(g => g.poNumber === 'PO-ARCH-1')!;
    expect(arch.errors.join(' | ')).toContain('已停用归档');

    const held = parsed.groups.find(g => g.poNumber === 'PO-HOLD-1')!;
    expect(held.errors.join(' | ')).toContain('往来已冻结');

    const conflict = parsed.groups.find(g => g.poNumber === 'PO-CONFLICT')!;
    const conflictText = conflict.errors.join(' | ');
    expect(conflictText).toContain('业务板块「面料」与同 PO 首行「成衣」不一致');
    expect(conflictText).toContain('贸易类型「国内贸易」与同 PO 首行「外贸出口」不一致');
    expect(conflictText).toContain('负责人「陈明」与同 PO 首行「林晓」不一致');
    expect(conflictText).not.toContain('u-sales-');
    expect(conflictText).not.toContain('domestic');
    expect(conflictText).not.toContain('fabric');
  });

  it('parses Excel date serials and inherits earliest line due when header due is blank', async () => {
    const { importCtx } = makeFixture();
    // 2026-10-15 in Excel serial (days since 1899-12-30)
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      [...ORDER_TEMPLATE_HEADERS],
      ['C-001', 'PO-SER-1', '成衣', '外贸出口', 'AW26', 'USD', 46310, '', '外套', '', 'ST-1', 50, '件', 12.34, '2026-12-18', '', ''],
      ['C-001', 'PO-SER-1', '成衣', '外贸出口', 'AW26', 'USD', '', '', '裤装', '', 'ST-2', 50, '件', 10, '2026-12-05', '', ''],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const bytes = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);
    const parsed = parseOrderImportRows(await parseSpreadsheetMatrix(bytes, 'test.xlsx'), importCtx);

    expect(parsed.validGroups).toHaveLength(1);
    expect(parseSpreadsheetDate(46310, '下单日期').value).toBe('2026-10-15');
    expect(parseSpreadsheetDate(1, '下单日期').value).toBe('1900-01-01');
    expect(parseSpreadsheetDate(60, '下单日期').error).toContain('不是有效的日历日期');
    expect(parsed.validGroups[0].orderDate).toBe('2026-10-15');
    expect(parsed.validGroups[0].due).toBe('2026-12-05');
  });

  it('recognizes common international English PO headers (PO#, Style No., Unit Price (USD), ETD/Ex-Factory Date, Color, Buyer, Remarks) and merges Color into line note', async () => {
    const { importCtx } = makeFixture();
    const csv = [
      'Buyer,PO#,Season,Style No.,Description,Color,Qty,Unit Price (USD),Ex-Factory Date,Remarks',
      'C-001,PO-EN-100,AW26,ST-EN-01,Sample Wool Coat,Navy Blue,200,$28.50,2026-12-18,Line 10',
      'C-001,PO-EN-100,AW26,ST-EN-02,Sample Wool Blazer,Charcoal,150,USD 34.00,2026-12-18,',
    ].join('\n');

    const matrix = await parseSpreadsheetMatrix(csv, 'buyer-po.csv');
    const parsed = parseOrderImportRows(matrix, importCtx);

    expect(parsed.fatalError).toBe('');
    expect(parsed.validGroups).toHaveLength(1);
    const group = parsed.validGroups[0];
    expect(group.customerId).toBe('cust-1');
    expect(group.poNumber).toBe('PO-EN-100');
    // 表头 Unit Price (USD) 自动推断币种为 USD（覆盖客户默认 EUR）
    expect(group.currency).toBe('USD');
    expect(group.due).toBe('2026-12-18');
    expect(group.lineCount).toBe(2);
    expect(group.totalAmount).toBe(200 * 28.5 + 150 * 34);
    expect(group.payload?.lines[0].note).toBe('Line 10 · 颜色: Navy Blue');
    expect(group.payload?.lines[1].note).toBe('颜色: Charcoal');

    // 再测 FOB Price + Ship Date / ETD + Style #
    const csv2 = [
      'Customer,PO Number,Season,Style #,Description,Qty,FOB Price,ETD',
      '示例客户A,PO-EN-200,SS27,ST-FOB-1,Sample Fabric Twill,300,14.25,2027-03-10',
    ].join('\n');
    const parsed2 = parseOrderImportRows(await parseSpreadsheetMatrix(csv2, 'fob.csv'), importCtx);
    expect(parsed2.fatalError).toBe('');
    expect(parsed2.validGroups).toHaveLength(1);
    expect(parsed2.validGroups[0].due).toBe('2027-03-10');
    expect(parsed2.validGroups[0].payload?.lines[0].price).toBe(14.25);
  });

  it('rejects missing required headers or empty tables cleanly', () => {
    const { importCtx } = makeFixture();
    expect(parseOrderImportRows([], importCtx).fatalError).toContain('表格为空');
    expect(parseOrderImportRows([['客户', '备注'], ['示例客户A', '测试']], importCtx).fatalError).toContain('缺少必需列');
    expect(parseSpreadsheetNumber('1,23,4', '数量').error).toContain('数字格式无效');
    expect(parseSpreadsheetDate('2026-02-29', '交期').error).toContain('不是有效的日历日期');
  });

  it('deduplicates header-level missing season/due errors, skips missing-due when headerDue is malformed, and sets hasMissingCustomer accurately', () => {
    const { importCtx } = makeFixture();
    const matrix: unknown[][] = [
      [...ORDER_TEMPLATE_HEADERS],
      // 第 2 行：未知客户 + 缺少季节 + 缺少表头交期（且未填条目交期）
      ['虚构客户XYZ', '', '面料', '外贸出口', '', 'USD', '', '', '测试面料', '', 'ST-1', 100, '米', 10, '', '', ''],
      // 第 3 行：未知客户 + 缺少季节 + 非法表头交期 2026/99/88（不应额外报缺少表头交期）
      ['测试客户B', '', '面料', '外贸出口', '', 'USD', '', '2026/99/88', '测试面料2', '', 'ST-2', 100, '米', 10, '', '', ''],
      // 第 4 行：已归档客户（hasMissingCustomer 应为 false）
      ['已归档客户', 'PO-ARCH-2', '面料', '外贸出口', 'AW26', 'USD', '', '2026-12-20', '测试面料3', '', 'ST-3', 100, '米', 10, '', '', ''],
    ];

    const parsed = parseOrderImportRows(matrix, importCtx);
    expect(parsed.groups).toHaveLength(3);

    const g1 = parsed.groups[0];
    expect(g1.hasMissingCustomer).toBe(true);
    expect(g1.errors.filter(e => e.includes('缺少季节'))).toHaveLength(1);
    expect(g1.errors.filter(e => e.includes('缺少表头交期'))).toHaveLength(1);
    // 逐行明细仍保留行级错误
    expect(parsed.rows[0].errors).toContain('缺少季节');
    expect(parsed.rows[0].errors).toContain('缺少表头交期（且未填条目交期）');

    const g2 = parsed.groups[1];
    expect(g2.hasMissingCustomer).toBe(true);
    expect(g2.errors.filter(e => e.includes('缺少季节'))).toHaveLength(1);
    expect(g2.errors.some(e => e.includes('不是有效的日历日期'))).toBe(true);
    expect(g2.errors.some(e => e.includes('缺少表头交期'))).toBe(false);

    const g3 = parsed.groups[2];
    expect(g3.hasMissingCustomer).toBe(false);
  });

  it('decodes UTF-8 (with/without BOM) and falls back to GB18030/GBK for Chinese Windows Excel CSVs', async () => {
    const { importCtx } = makeFixture();
    const utf8Text = '客户名/编号,PO号\n示例客户A,PO-1\n';
    const utf8Bytes = new TextEncoder().encode(utf8Text);
    const bomBytes = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8Bytes]);
    expect(decodeCsvBytes(utf8Bytes)).toBe(utf8Text);
    expect(decodeCsvBytes(bomBytes)).toBe(utf8Text);
    // 合法 UTF-8 中含字面量 U+FFFD 不得被误判回退 GB18030
    const withReplacement = '客户名/编号,PO号\n示例\uFFFD,PO-1\n';
    expect(decodeCsvBytes(new TextEncoder().encode(withReplacement))).toBe(withReplacement);

    // Windows 中文 Excel 另存的 GB18030 CSV（含全角数量、全角货币单价与带时间戳日期）
    const gb18030OrderBytes = new Uint8Array([
      191, 205, 187, 167, 195, 251, 47, 177, 224, 186, 197, 44, 80, 79, 186, 197, 44, 210, 181, 206, 241, 176, 229, 191,
      233, 44, 195, 179, 210, 215, 192, 224, 208, 205, 44, 188, 190, 189, 218, 44, 177, 210, 214, 214, 44, 207, 194,
      181, 165, 200, 213, 198, 218, 44, 177, 237, 205, 183, 189, 187, 198, 218, 44, 198, 183, 195, 251, 44, 211, 162,
      206, 196, 198, 183, 195, 251, 44, 191, 238, 186, 197, 47, 198, 183, 186, 197, 44, 202, 253, 193, 191, 44, 181,
      165, 206, 187, 44, 181, 165, 188, 219, 44, 204, 245, 196, 191, 189, 187, 198, 218, 44, 204, 245, 196, 191, 177,
      184, 215, 162, 47, 191, 205, 187, 167, 208, 208, 186, 197, 44, 184, 186, 212, 240, 200, 203, 208, 213, 195, 251,
      13, 10, 202, 190, 192, 253, 191, 205, 187, 167, 65, 44, 80, 79, 45, 71, 66, 75, 45, 48, 49, 44, 195, 230, 193,
      207, 44, 205, 226, 195, 179, 179, 246, 191, 218, 44, 65, 87, 50, 54, 44, 85, 83, 68, 44, 50, 48, 50, 54, 45, 48,
      53, 45, 50, 48, 32, 48, 48, 58, 48, 48, 58, 48, 48, 44, 50, 48, 50, 54, 47, 49, 50, 47, 50, 48, 32, 49, 52, 58,
      51, 48, 44, 190, 171, 183, 196, 209, 242, 195, 171, 196, 216, 44, 84, 111, 116, 97, 108, 32, 67, 111, 116, 116,
      111, 110, 32, 84, 119, 105, 108, 108, 44, 71, 66, 75, 45, 48, 49, 44, 163, 177, 163, 172, 163, 176, 163, 176,
      163, 176, 44, 195, 215, 44, 163, 164, 163, 178, 163, 184, 163, 174, 163, 181, 163, 176, 44, 44, 214, 208, 206,
      196, 177, 184, 215, 162, 44, 193, 214, 207, 254, 13, 10,
    ]);
    expect(new TextDecoder('utf-8').decode(gb18030OrderBytes)).toContain('\uFFFD');

    const file = new File([gb18030OrderBytes], 'orders-gb18030.csv', { type: 'text/csv' });
    (file as any).arrayBuffer = async () =>
      gb18030OrderBytes.buffer.slice(gb18030OrderBytes.byteOffset, gb18030OrderBytes.byteOffset + gb18030OrderBytes.byteLength);
    const content = await readBrowserSpreadsheetFile(file);
    const matrix = await parseSpreadsheetMatrix(content, file.name);
    const parsed = parseOrderImportRows(matrix, importCtx);

    expect(parsed.fatalError).toBe('');
    expect(parsed.validGroups).toHaveLength(1);
    expect(parsed.validGroups[0]).toMatchObject({
      customerId: 'cust-1',
      poNumber: 'PO-GBK-01',
      orderDate: '2026-05-20',
      due: '2026-12-20',
      totalAmount: 28500,
    });
    expect(parsed.rows[0]).toMatchObject({
      name: '精纺羊毛呢',
      nameEn: 'Total Cotton Twill',
      qty: 1000,
      price: 28.5,
      note: '中文备注',
    });

    // 当运行环境不支持 gb18030 时，优雅降级至 gbk / 非严格 utf-8 而不抛错
    const OrigDecoder = globalThis.TextDecoder;
    const spy = vi.spyOn(globalThis, 'TextDecoder').mockImplementation(function (label?: string, options?: TextDecoderOptions) {
      if (label && label.toLowerCase() !== 'utf-8') throw new RangeError('unsupported');
      return new OrigDecoder('utf-8', options);
    } as any);
    try {
      expect(() => decodeCsvBytes(gb18030OrderBytes)).not.toThrow();
    } finally {
      spy.mockRestore();
    }
  });

  it('normalizes full-width numbers/currencies, strips ERP date timestamps, and rejects conflicting currencies or multi-cell text', () => {
    // 全角数字与单侧货币符号/代码
    expect(parseSpreadsheetNumber('１，２５０．５０', '数量')).toEqual({ value: 1250.5 });
    expect(parseSpreadsheetNumber('＋１００', '数量')).toEqual({ value: 100 });
    expect(parseSpreadsheetNumber('－２５．５', '单价')).toEqual({ value: -25.5 });
    expect(parseSpreadsheetNumber('$28.50', '单价')).toEqual({ value: 28.5 });
    expect(parseSpreadsheetNumber('¥1,280.50', '单价')).toEqual({ value: 1280.5 });
    expect(parseSpreadsheetNumber('￥１，２８０．５０', '单价')).toEqual({ value: 1280.5 });
    expect(parseSpreadsheetNumber('€19.99', '单价')).toEqual({ value: 19.99 });
    expect(parseSpreadsheetNumber('£45.00', '单价')).toEqual({ value: 45 });
    expect(parseSpreadsheetNumber('USD 34.00', '单价')).toEqual({ value: 34 });
    expect(parseSpreadsheetNumber('34.00 USD', '单价')).toEqual({ value: 34 });
    expect(parseSpreadsheetNumber('CNY 108.25', '单价')).toEqual({ value: 108.25 });
    expect(parseSpreadsheetNumber('RMB 108.25', '单价')).toEqual({ value: 108.25 });
    expect(parseSpreadsheetNumber('19.99 EUR', '单价')).toEqual({ value: 19.99 });
    expect(parseSpreadsheetNumber('45 GBP', '单价')).toEqual({ value: 45 });
    expect(parseSpreadsheetNumber('HKD 88.8', '单价')).toEqual({ value: 88.8 });
    expect(parseSpreadsheetNumber('１０８．２５元', '单价')).toEqual({ value: 108.25 });
    expect(parseSpreadsheetNumber('-$28.50', '单价')).toEqual({ value: -28.5 });
    expect(parseSpreadsheetNumber('$-28.50', '单价')).toEqual({ value: -28.5 });
    expect(parseSpreadsheetNumber('-100元', '单价')).toEqual({ value: -100 });

    // 拒绝冲突双货币、双侧货币、纯货币字符与含制表符/换行符的多格文本
    expect(parseSpreadsheetNumber('$100 EUR', '单价').error).toBeTruthy();
    expect(parseSpreadsheetNumber('¥100 USD', '单价').error).toBeTruthy();
    expect(parseSpreadsheetNumber('$100 USD', '单价').error).toBeTruthy();
    expect(parseSpreadsheetNumber('USD ¥100', '单价').error).toBeTruthy();
    expect(parseSpreadsheetNumber('100元USD', '单价').error).toBeTruthy();
    expect(parseSpreadsheetNumber('$$100', '单价').error).toBeTruthy();
    expect(parseSpreadsheetNumber('USD', '单价').error).toBeTruthy();
    expect(parseSpreadsheetNumber('100\t200', '数量').error).toBeTruthy();
    expect(parseSpreadsheetNumber('100\n200', '数量').error).toBeTruthy();
    expect(parseSpreadsheetNumber('100\r\n200', '数量').error).toBeTruthy();

    // 全角日期与 ERP 时间戳剥离
    expect(parseSpreadsheetDate('2026-05-20 00:00:00', '交期')).toEqual({ value: '2026-05-20' });
    expect(parseSpreadsheetDate('2026/05/20 14:30', '交期')).toEqual({ value: '2026-05-20' });
    expect(parseSpreadsheetDate('2026-05-20T00:00:00Z', '交期')).toEqual({ value: '2026-05-20' });
    expect(parseSpreadsheetDate('2026-05-20T14:30:00+08:00', '交期')).toEqual({ value: '2026-05-20' });
    expect(parseSpreadsheetDate('２０２６－０５－２０　１４：３０', '交期')).toEqual({ value: '2026-05-20' });
    expect(parseSpreadsheetDate('２０２６／５／２', '交期')).toEqual({ value: '2026-05-02' });
    expect(parseSpreadsheetDate(46310.75, '交期')).toEqual({ value: '2026-10-15' });
    expect(parseSpreadsheetDate('2026-05-20 25:00:00', '交期').error).toBeTruthy();
    expect(parseSpreadsheetDate('2026-02-29 00:00:00', '交期').error).toContain('不是有效的日历日期');
    expect(parseSpreadsheetDate('2026-05-20\t14:30', '交期').error).toBeTruthy();
  });

  it('skips genuine PO summary/subtotal rows while preserving real items named "Total Cotton Twill"', () => {
    const { importCtx } = makeFixture();
    const matrix: unknown[][] = [
      [...ORDER_TEMPLATE_HEADERS],
      ['C-001', 'PO-SUM-1', '面料', '外贸出口', 'AW26', 'USD', '2026-05-20 00:00:00', '2026-12-20', 'Total Cotton Twill', 'Total Cotton Twill', 'FAB-TW-1', 300, '米', '$12.50', '', '', ''],
      ['C-001', 'PO-SUM-1', '面料', '外贸出口', 'AW26', 'USD', '', '2026-12-20', '精纺羊绒呢', '', 'FAB-WL-2', 200, '米', '18.00 USD', '', '', ''],
      ['小计', '', '', '', '', '', '', '', '', '', '', 500, '米', 7350, '', '', ''],
      ['Grand Total', '', '', '', '', 'USD', '', '', '', '', '', 500, '米', 7350, '', '', ''],
      ['', '', '', '', '', '', '', '', 'Sub-total', '', '', 500, '', 7350, '', '', ''],
    ];

    const parsed = parseOrderImportRows(matrix, importCtx);
    expect(parsed.fatalError).toBe('');
    expect(parsed.skippedSummaryRows).toBe(3);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0].name).toBe('Total Cotton Twill');
    expect(parsed.validGroups).toHaveLength(1);
    expect(parsed.validGroups[0].lineCount).toBe(2);
    expect(parsed.validGroups[0].totalAmount).toBe(300 * 12.5 + 200 * 18);

    // 即使把「品名」放在第一列，包含 Total 字样的真实品名也绝不被误杀
    const nameFirstMatrix: unknown[][] = [
      ['品名', '款号', '客户', 'PO号', '季节', '交期', '数量', '单价'],
      ['Total Cotton Twill', 'FAB-01', 'C-001', 'PO-NF-1', 'AW26', '2026-12-20', 100, 15],
      ['合计', '', '', '', '', '', 100, 1500],
    ];
    const parsed2 = parseOrderImportRows(nameFirstMatrix, importCtx);
    expect(parsed2.fatalError).toBe('');
    expect(parsed2.skippedSummaryRows).toBe(1);
    expect(parsed2.rows).toHaveLength(1);
    expect(parsed2.rows[0].name).toBe('Total Cotton Twill');
  });

  it('auto-detects the best data sheet in a multi-sheet workbook (cover Sheet 0 + order Sheet 1) and supports switching sheets', async () => {
    const { importCtx } = makeFixture();
    const wb = XLSX.utils.book_new();
    const coverSheet = XLSX.utils.aoa_to_sheet([
      ['2026 年度订单汇总封面'],
      ['制表人', '合成测试'],
      ['说明', '明细在第二张工作表'],
    ]);
    const sheetA = XLSX.utils.aoa_to_sheet([
      [...ORDER_TEMPLATE_HEADERS],
      ['C-001', 'PO-SHEET-A', '成衣', '外贸出口', 'AW26', 'USD', '', '2026-12-18', '春季风衣', '', 'ST-A1', 120, '件', 40, '', '', ''],
    ]);
    const sheetB = XLSX.utils.aoa_to_sheet([
      [...ORDER_TEMPLATE_HEADERS],
      ['C-001', 'PO-SHEET-B', '面料', '外贸出口', 'SS27', 'EUR', '', '2027-03-10', '精纺斜纹布', '', 'FB-B1', 500, '米', 22, '', '', ''],
    ]);
    XLSX.utils.book_append_sheet(wb, coverSheet, '封面说明');
    XLSX.utils.book_append_sheet(wb, sheetA, '订单明细A');
    XLSX.utils.book_append_sheet(wb, sheetB, '订单明细B');
    const bytes = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);

    const parsedWb = await parseSpreadsheetWorkbook(bytes, 'multi-sheet-orders.xlsx');
    expect(parsedWb.sheetNames).toEqual(['封面说明', '订单明细A', '订单明细B']);
    expect(parsedWb.activeSheet).toBe('订单明细A');

    const resA = parseOrderImportRows(parsedWb.matrix, importCtx);
    expect(resA.validGroups).toHaveLength(1);
    expect(resA.validGroups[0].poNumber).toBe('PO-SHEET-A');

    const resB = parseOrderImportRows(parsedWb.selectSheet('订单明细B'), importCtx);
    expect(resB.validGroups).toHaveLength(1);
    expect(resB.validGroups[0].poNumber).toBe('PO-SHEET-B');
    expect(resB.validGroups[0].currency).toBe('EUR');

    expect(() => parsedWb.selectSheet('不存在的工作表')).toThrow('未找到工作表');
  });

  it('W82-Fix-C: preserves 13-digit numbers, normalizes IEEE-754 tails and -0, uses local Date components, ignores cellDates:true, and enforces exact UTF-8 byte limit', async () => {
    expect(parseSpreadsheetNumber(123456789.1234, '数量')).toEqual({ value: 123456789.1234 });
    expect(parseSpreadsheetNumber(1234567890123, 'PO号')).toEqual({ value: 1234567890123 });
    expect(parseSpreadsheetNumber(0.1 + 0.2, '单价')).toEqual({ value: 0.3 });
    expect(Object.is(parseSpreadsheetNumber(-0, '数量').value, 0)).toBe(true);

    // Date branch uses local calendar components (ensures TZ=Asia/Shanghai new Date(2026, 9, 15) stays '2026-10-15')
    expect(parseSpreadsheetDate(new Date(2026, 9, 15), '交期')).toEqual({ value: '2026-10-15' });
    expect(parseSpreadsheetDate(new Date(2026, 9, 15, 0, 0, 0), '交期')).toEqual({ value: '2026-10-15' });

    // parseSpreadsheetWorkbook ignores deprecated cellDates:true and preserves Excel serial numbers
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([['日期'], [46310]]);
    ws['A2'].z = 'yyyy-mm-dd';
    XLSX.utils.book_append_sheet(wb, ws, 'Dates');
    const bytes = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);
    const parsedWb = await parseSpreadsheetWorkbook(bytes, 'dates.xlsx', { cellDates: true });
    expect(typeof parsedWb.matrix[1][0]).toBe('number');
    expect(parseSpreadsheetDate(parsedWb.matrix[1][0], '交期')).toEqual({ value: '2026-10-15' });

    // UTF-8 byte length: 3-byte CJK chars vs ASCII, plus lone high surrogate fallback without TextEncoder
    expect(utf8ByteLength('abc')).toBe(3);
    expect(utf8ByteLength('中')).toBe(3);
    const savedTextEncoder = globalThis.TextEncoder;
    try {
      (globalThis as any).TextEncoder = undefined;
      expect(utf8ByteLength('\uD800中')).toBe(6);
      expect(utf8ByteLength('\uD83D\uDE00')).toBe(4);
    } finally {
      globalThis.TextEncoder = savedTextEncoder;
    }
    const overByteLimit = '中'.repeat(Math.floor(MAX_SPREADSHEET_FILE_BYTES / 3) + 1);
    expect(overByteLimit.length).toBeLessThan(MAX_SPREADSHEET_FILE_BYTES);
    expect(() => assertSpreadsheetTextWithinLimit(overByteLimit)).toThrow('上限');
    const withinByteLimit = '中'.repeat(Math.floor(MAX_SPREADSHEET_FILE_BYTES / 3));
    expect(() => assertSpreadsheetTextWithinLimit(withinByteLimit)).not.toThrow();
  });

  it('W4-A P0-1: locates table header within first 30 rows and auto-extracts KV single-document PO header metadata', async () => {
    const { importCtx } = makeFixture();
    const matrix: unknown[][] = [
      ['PURCHASE ORDER', 'PURCHASE ORDER', 'PURCHASE ORDER', 'PURCHASE ORDER', 'PURCHASE ORDER'],
      ['Mock Apparel Co · External PO'],
      ['Buyer:', '示例客户A', '', 'PO#:', 'PO-KV-2026-01'],
      ['Season: AW26', '', 'Delivery Date: 15-Oct-2026', '', 'Currency: USD'],
      [],
      ['Style#', 'Style Name', 'Color', 'Ord Qty (PCS)', 'Unit Cost ($)', 'Total ($)'],
      ['ST-KV-01', 'Sample Wool Coat', 'Navy', 300, '$28.50', 8550],
      ['ST-KV-02', 'Sample Cashmere Vest', 'Camel', 200, '35.00', 7000],
    ];

    const parsed = parseOrderImportRows(matrix, importCtx);
    expect(parsed.fatalError).toBe('');
    expect(parsed.diagnostics.detectedHeaderRow).toBe(6);
    expect(parsed.diagnostics.extractedDefaults).toEqual({
      customerRaw: '示例客户A',
      poNumber: 'PO-KV-2026-01',
      season: 'AW26',
      due: '2026-10-15',
      currency: 'USD',
    });
    expect(parsed.diagnostics.unmappedColumns).toEqual(['Total ($)']);
    expect(parsed.validGroups).toHaveLength(1);
    const group = parsed.validGroups[0];
    expect(group).toMatchObject({
      customerId: 'cust-1',
      poNumber: 'PO-KV-2026-01',
      season: 'AW26',
      due: '2026-10-15',
      currency: 'USD',
      lineCount: 2,
      totalAmount: 300 * 28.5 + 200 * 35,
    });
  });

  it('W4-A P0-2: expands bounded sheet !merges, respects Excel 1904 date epoch, and parses English/US/2-digit dates', async () => {
    const { importCtx } = makeFixture();

    // 1) Merged cells (vertical PO#/Customer/Delivery Date merge + horizontal title banner + oversized merge guard)
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ['MOCK BUYER PURCHASE ORDER', '', '', '', '', '', ''],
      ['Customer', 'PO#', 'Season', 'Del Date', 'Style#', 'Garment Desc', 'Total Units', 'FOB Cost (€)'],
      ['C-001', 'PO-MERGE-01', 'AW26', 44848, 'M-01', 'Coat A', 100, 30],
      ['', '', '', '', 'M-02', 'Coat B', 150, 40],
      ['', '', '', '', 'M-03', 'Coat C', 50, 50],
    ]);
    ws['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 7 } }, // banner
      { s: { r: 2, c: 0 }, e: { r: 4, c: 0 } }, // Customer merged across 3 rows
      { s: { r: 2, c: 1 }, e: { r: 4, c: 1 } }, // PO# merged across 3 rows
      { s: { r: 2, c: 2 }, e: { r: 4, c: 2 } }, // Season merged across 3 rows
      { s: { r: 2, c: 3 }, e: { r: 4, c: 3 } }, // 1904 serial 44848 merged across 3 rows
      { s: { r: 0, c: 0 }, e: { r: 1000, c: 2 } }, // > 500 cells -> skipped safely
    ];
    wb.Workbook = { WBProps: { date1904: true } };
    XLSX.utils.book_append_sheet(wb, ws, 'Orders1904');
    const bytes = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);

    const parsedWb = await parseSpreadsheetWorkbook(bytes, 'mac-1904-merged.xlsx');
    expect(parsedWb.date1904).toBe(true);
    const parsed = parseOrderImportRows(parsedWb.matrix, { ...importCtx, date1904: parsedWb.date1904 });
    expect(parsed.fatalError).toBe('');
    expect(parsed.diagnostics.detectedHeaderRow).toBe(2);
    expect(parsed.validGroups).toHaveLength(1);
    expect(parsed.validGroups[0]).toMatchObject({
      customerId: 'cust-1',
      poNumber: 'PO-MERGE-01',
      season: 'AW26',
      due: '2026-10-15', // 1904 serial 44848 -> 2026-10-15 (NOT 2022-10-14)
      currency: 'EUR', // extracted from "FOB Cost (€)"
      lineCount: 3,
      totalAmount: 100 * 30 + 150 * 40 + 50 * 50,
    });

    // 2) Direct 1904 date serial checks
    expect(parseSpreadsheetDate(44848, '交期', { date1904: true })).toEqual({ value: '2026-10-15' });
    expect(parseSpreadsheetDate(0, '交期', { date1904: true })).toEqual({ value: '1904-01-01' });

    // 3) English & US/EU/2-digit dates
    expect(parseSpreadsheetDate('15-Oct-2026', '交期')).toEqual({ value: '2026-10-15' });
    expect(parseSpreadsheetDate('5 Oct 2026', '交期')).toEqual({ value: '2026-10-05' });
    expect(parseSpreadsheetDate('15-Oct-26', '交期')).toEqual({ value: '2026-10-15' });
    expect(parseSpreadsheetDate('Oct 15, 2026', '交期')).toEqual({ value: '2026-10-15' });
    expect(parseSpreadsheetDate('October 5, 2026', '交期')).toEqual({ value: '2026-10-05' });
    expect(parseSpreadsheetDate('Oct 15, 26', '交期')).toEqual({ value: '2026-10-15' });
    expect(parseSpreadsheetDate('10/15/2026', '交期')).toEqual({ value: '2026-10-15' });
    expect(parseSpreadsheetDate('10/15/26', '交期')).toEqual({ value: '2026-10-15' });
    expect(parseSpreadsheetDate('15/10/2026', '交期')).toEqual({ value: '2026-10-15' });
    expect(parseSpreadsheetDate('10/10/26', '交期')).toEqual({ value: '2026-10-10' });
    expect(parseSpreadsheetDate('05/06/2026', '交期').error).toContain('月日顺序不明确');

    // 4) Table-consistent US date order disambiguates MM/DD/YYYY & M/D/YY across rows
    const usDateMatrix: unknown[][] = [
      ['Buyer', 'PO#', 'Season', 'Style#', 'Description', 'Units', 'Rate ($)', 'Ship Window'],
      ['C-001', 'PO-US-1', 'AW26', 'US-1', 'Jacket A', 100, 20, '10/15/2026'],
      ['C-001', 'PO-US-1', 'AW26', 'US-2', 'Jacket B', 100, 25, '10/15/2026'],
      ['C-001', 'PO-US-2', 'AW26', 'US-3', 'Jacket C', 100, 30, '11/5/26'],
    ];
    const usParsed = parseOrderImportRows(usDateMatrix, importCtx);
    expect(usParsed.fatalError).toBe('');
    expect(usParsed.validGroups).toHaveLength(2);
    expect(usParsed.validGroups[0].due).toBe('2026-10-15');
    expect(usParsed.validGroups[1].due).toBe('2026-11-05');
  });

  it('W4-A P0-3: degrades optional duplicate columns into notes with warnings, blocks required conflicts, and supports defaults for single-customer POs', () => {
    const { importCtx } = makeFixture();

    // 1) Optional duplicate columns (Ex-Fty + Cancel Date + In-DC Date) -> primary kept, secondary merged into note + warning
    const dupOptMatrix: unknown[][] = [
      ['Buyer', 'PO#', 'Season', 'Style#', 'Description', 'Order Units', 'Rate (GBP)', 'Ex-Fty', 'Cancel Date', 'In-DC Date'],
      ['C-001', 'PO-DUP-OPT', 'AW26', 'ST-D1', 'Sample Trench', 100, 42, '15-Oct-2026', '30-Oct-2026', '10-Nov-2026'],
    ];
    const dupOptRes = parseOrderImportRows(dupOptMatrix, importCtx);
    expect(dupOptRes.fatalError).toBe('');
    expect(dupOptRes.diagnostics.warnings).toHaveLength(1);
    expect(dupOptRes.diagnostics.warnings[0]).toContain('Ex-Fty');
    expect(dupOptRes.validGroups).toHaveLength(1);
    expect(dupOptRes.validGroups[0].due).toBe('2026-10-15');
    expect(dupOptRes.validGroups[0].currency).toBe('GBP');
    expect(dupOptRes.validGroups[0].payload?.lines[0].note).toContain('Cancel Date: 2026-10-30');
    expect(dupOptRes.validGroups[0].payload?.lines[0].note).toContain('In-DC Date: 2026-11-10');

    // 2) Required duplicate columns (Qty + Order Units) -> blocked with structured diagnostics
    const dupReqMatrix: unknown[][] = [
      ['Buyer', 'PO#', 'Style#', 'Description', 'Qty', 'Order Units', 'Unit Price'],
      ['C-001', 'PO-DUP-REQ', 'ST-1', 'Coat', 100, 200, 30],
    ];
    const dupReqRes = parseOrderImportRows(dupReqMatrix, importCtx);
    expect(dupReqRes.fatalError).toContain('必需列「数量」同时匹配到多列');
    expect(dupReqRes.diagnostics.detectedHeaderRow).toBe(1);
    expect(dupReqRes.diagnostics.mappedColumns.filter(c => c.targetKey === 'qty')).toHaveLength(2);

    // 3) Single-customer PO missing Customer/Season/Due/PO# -> blocked without defaults, succeeds with defaults
    const singleCustMatrix: unknown[][] = [
      ['Style#', 'Description', 'Qty (PCS)', 'Unit Price ($)', 'Extra Ref'],
      ['SC-01', 'Mock Parka', 250, 38.5, 'REF-9'],
    ];
    const withoutDefaults = parseOrderImportRows(singleCustMatrix, importCtx);
    expect(withoutDefaults.fatalError).toContain('缺少必需列');
    expect(withoutDefaults.diagnostics.missingRequiredKeys).toEqual(['customer']);
    expect(withoutDefaults.diagnostics.missingDefaultableKeys).toEqual(['customer', 'season', 'due', 'poNumber']);
    expect(withoutDefaults.diagnostics.unmappedColumns).toEqual(['Extra Ref']);

    const withDefaults = parseOrderImportRows(singleCustMatrix, {
      ...importCtx,
      defaults: {
        customerId: 'cust-1',
        season: 'AW26',
        due: '2026-12-20',
        poNumber: 'PO-SINGLE-01',
      },
    });
    expect(withDefaults.fatalError).toBe('');
    expect(withDefaults.validGroups).toHaveLength(1);
    expect(withDefaults.validGroups[0]).toMatchObject({
      customerId: 'cust-1',
      poNumber: 'PO-SINGLE-01',
      season: 'AW26',
      due: '2026-12-20',
      currency: 'USD',
      totalAmount: 250 * 38.5,
    });
  });
});
