import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { createOrderGovernance } from '../../../../server/src/shared/mistOrderGovernance';
import {
  buildOrderImportTemplateWorkbook,
  ORDER_TEMPLATE_HEADERS,
  parseOrderImportRows,
  parseSpreadsheetDate,
  parseSpreadsheetMatrix,
  parseSpreadsheetNumber,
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
});
