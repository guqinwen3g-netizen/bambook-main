import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { applyMistCommand, createMistState, type MistContext } from '../../../../server/src/shared/mistWorkspace';
import type { FabricCostMaterial } from '../../../../server/src/shared/mistFabricCosting';
import {
  buildFabricMaterialTemplateWorkbook,
  MATERIAL_TEMPLATE_HEADERS,
  parseFabricMaterialImportRows,
  parseSpreadsheetMatrix,
  parseSpreadsheetWorkbook,
  readBrowserSpreadsheetFile,
  scoreFabricMaterialSheet,
} from './fabricMaterialExcelImport';

describe('fabricMaterialExcelImport 纯解析与零泄露模板', () => {
  it('generates a synthetic-only .xlsx template and round-trips through platform.fabricCost.material.save', async () => {
    let seq = 0;
    const ctx: MistContext = {
      id: () => `fm-${++seq}`,
      actorId: 'u-admin',
      actorName: '定价管理员',
      now: '2026-10-15T02:00:00.000Z',
    };
    const bytes = await buildFabricMaterialTemplateWorkbook();
    const matrix = await parseSpreadsheetMatrix(bytes, '原料参考价批量导入模板.xlsx');
    const parsed = parseFabricMaterialImportRows(matrix, []);

    expect(parsed.fatalError).toBe('');
    expect(parsed.validRows).toHaveLength(2);
    expect(parsed.invalidRows).toHaveLength(0);
    expect(parsed.validRows[0]).toMatchObject({
      name: '合成纤维A',
      fiberKey: 'fiber_a',
      isSpecialFiber: false,
      pricePerKg: 100,
      action: 'create',
    });
    expect(parsed.validRows[1]).toMatchObject({
      name: '合成特种纤维B',
      fiberKey: 'fiber_b',
      isSpecialFiber: true,
      pricePerKg: 480,
      action: 'create',
    });

    let state = createMistState(ctx, 'empty');
    for (const row of parsed.validRows) {
      state = applyMistCommand(
        state,
        { type: 'platform.fabricCost.material.save', payload: row.payload! },
        ctx,
      ).state;
    }
    expect(state.platform.fabricCostMaterials).toHaveLength(2);
  });

  it('detects existing material for update, rejects duplicates, bad fiber keys, invalid flags, and non-positive prices', async () => {
    const existing: FabricCostMaterial[] = [
      {
        id: 'mat-1',
        name: '合成纤维A',
        spec: '示例规格 60S',
        fiberKey: 'fiber_a',
        isSpecialFiber: false,
        pricePerKg: 95,
        currency: 'CNY',
        updatedAt: '2026-10-01T00:00:00Z',
        updatedBy: '管理员',
      },
    ];
    const csv = [
      MATERIAL_TEMPLATE_HEADERS.join(','),
      '合成纤维A,示例规格 60S,FIBER_A,常规纤维,108.25,调价更新',
      '合成纤维A,示例规格 60S,fiber_a,否,110,重复行',
      '合成特种C,,fiber c!,未知标记,-20,',
      '合成纤维D,,fiber_d,特种纤维,0,',
    ].join('\n');

    const parsed = parseFabricMaterialImportRows(await parseSpreadsheetMatrix(csv, 'materials.csv'), existing);
    expect(parsed.fatalError).toBe('');
    expect(parsed.validRows).toHaveLength(1);
    expect(parsed.validRows[0]).toMatchObject({
      action: 'update',
      existingId: 'mat-1',
      fiberKey: 'fiber_a',
      pricePerKg: 108.25,
    });
    expect(parsed.validRows[0].payload?.id).toBe('mat-1');

    expect(parsed.invalidRows).toHaveLength(3);
    expect(parsed.invalidRows[0].errors.join(' | ')).toContain('与第 2 行原料重复');
    expect(parsed.invalidRows[1].errors.join(' | ')).toContain('特种纤维标记');
    expect(parsed.invalidRows[2].errors.join(' | ')).toContain('必须大于零');
  });

  it('requires exact name+fiberKey+spec match for updates and preserves existing note when blank', async () => {
    const existing: FabricCostMaterial[] = [
      {
        id: 'mat-spec',
        name: '合成纤维A',
        spec: '示例规格 60S',
        fiberKey: 'fiber_a',
        isSpecialFiber: false,
        pricePerKg: 95,
        currency: 'CNY',
        note: '原有长期备注',
        updatedAt: '2026-10-01T00:00:00Z',
        updatedBy: '管理员',
      },
    ];
    const csv = [
      MATERIAL_TEMPLATE_HEADERS.join(','),
      // 空规格不得模糊匹配并抹除已有 60S 规格，应作为独立新增记录
      '合成纤维A,,fiber_a,否,98,',
      // 完整三元组匹配更新，留空备注应保留原有备注
      '合成纤维A,示例规格 60S,fiber_a,否,102,',
    ].join('\n');

    const parsed = parseFabricMaterialImportRows(await parseSpreadsheetMatrix(csv, 'materials.csv'), existing);
    expect(parsed.fatalError).toBe('');
    expect(parsed.validRows).toHaveLength(2);
    expect(parsed.validRows[0]).toMatchObject({ action: 'create', spec: '', pricePerKg: 98 });
    expect(parsed.validRows[0].payload?.id).toBeUndefined();
    expect(parsed.validRows[1]).toMatchObject({
      action: 'update',
      existingId: 'mat-spec',
      spec: '示例规格 60S',
      pricePerKg: 102,
      note: '原有长期备注',
    });
    expect(parsed.validRows[1].payload?.id).toBe('mat-spec');
    expect(parsed.validRows[1].payload?.note).toBe('原有长期备注');
  });

  it('reports fatal errors for empty files or missing required columns', () => {
    expect(parseFabricMaterialImportRows([], []).fatalError).toContain('表格为空');
    expect(parseFabricMaterialImportRows([['原料名称', '备注'], ['合成纤维A', '']], []).fatalError).toContain('缺少必需列');
  });

  it('supports GB18030 Chinese CSV, full-width/currency prices, and rejects conflicting currencies or multi-cell prices', async () => {
    const gb18030MatBytes = new Uint8Array([
      212, 173, 193, 207, 195, 251, 179, 198, 44, 185, 230, 184, 241, 44, 207, 203, 206, 172, 185, 233, 192, 224, 188,
      252, 44, 204, 216, 214, 214, 207, 203, 206, 172, 44, 186, 172, 203, 176, 181, 165, 188, 219, 40, 67, 78, 89, 47,
      107, 103, 41, 44, 177, 184, 215, 162, 13, 10, 186, 207, 179, 201, 209, 242, 195, 171, 207, 203, 206, 172, 44, 54,
      48, 214, 167, 44, 119, 111, 111, 108, 95, 97, 44, 183, 241, 44, 163, 164, 163, 177, 163, 178, 163, 184, 163, 174,
      163, 181, 163, 176, 44, 214, 208, 206, 196, 177, 184, 215, 162, 13, 10,
    ]);
    const file = new File([gb18030MatBytes], 'materials-gb18030.csv', { type: 'text/csv' });
    (file as any).arrayBuffer = async () =>
      gb18030MatBytes.buffer.slice(gb18030MatBytes.byteOffset, gb18030MatBytes.byteOffset + gb18030MatBytes.byteLength);
    const content = await readBrowserSpreadsheetFile(file);
    const wb = await parseSpreadsheetWorkbook(content, file.name, { scoreSheet: scoreFabricMaterialSheet });
    const parsed = parseFabricMaterialImportRows(wb.matrix, []);

    expect(parsed.fatalError).toBe('');
    expect(parsed.validRows).toHaveLength(1);
    expect(parsed.validRows[0]).toMatchObject({
      name: '合成羊毛纤维',
      spec: '60支',
      fiberKey: 'wool_a',
      pricePerKg: 128.5,
      note: '中文备注',
    });

    // 冲突双货币与含制表符多格单价必须被拦截
    const badRes = parseFabricMaterialImportRows(
      [
        [...MATERIAL_TEMPLATE_HEADERS],
        ['合成纤维X', '', 'fiber_x', '否', '$100 CNY', '双货币'],
        ['合成纤维Y', '', 'fiber_y', '否', '100\t200', '多格粘贴'],
      ],
      [],
    );
    expect(badRes.validRows).toHaveLength(0);
    expect(badRes.invalidRows).toHaveLength(2);
  });

  it('skips summary/subtotal rows while keeping real materials containing "Total" (e.g. "Total Cotton Twill")', () => {
    const matrix: unknown[][] = [
      [...MATERIAL_TEMPLATE_HEADERS],
      ['Total Cotton Twill', '60S', 'cotton_twill', '否', '120.5元', '真实原料'],
      ['合成纤维B', '40S', 'fiber_b', '否', '¥95.00', ''],
      ['合计', '', '', '', 215.5, ''],
      ['Grand Total', '', '', '', '¥215.50', '共2项'],
      ['Sub-total', '', '', '', 215.5, ''],
    ];

    const parsed = parseFabricMaterialImportRows(matrix, []);
    expect(parsed.fatalError).toBe('');
    expect(parsed.skippedSummaryRows).toBe(3);
    expect(parsed.validRows).toHaveLength(2);
    expect(parsed.validRows[0]).toMatchObject({ name: 'Total Cotton Twill', pricePerKg: 120.5 });
    expect(parsed.validRows[1]).toMatchObject({ name: '合成纤维B', pricePerKg: 95 });
  });

  it('auto-detects the fabric material sheet when Sheet 0 is a cover sheet', async () => {
    const wb = XLSX.utils.book_new();
    const cover = XLSX.utils.aoa_to_sheet([['原料参考价汇总封面'], ['发布周期', '2026Q4']]);
    const matSheet = XLSX.utils.aoa_to_sheet([
      [...MATERIAL_TEMPLATE_HEADERS],
      ['合成纤维A', '60S', 'fiber_a', '否', '￥１０５．５０', '来自第二表'],
    ]);
    XLSX.utils.book_append_sheet(wb, cover, '封面');
    XLSX.utils.book_append_sheet(wb, matSheet, '原料参考价明细');
    const bytes = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);

    const parsedWb = await parseSpreadsheetWorkbook(bytes, 'materials-cover.xlsx', {
      scoreSheet: scoreFabricMaterialSheet,
    });
    expect(parsedWb.sheetNames).toEqual(['封面', '原料参考价明细']);
    expect(parsedWb.activeSheet).toBe('原料参考价明细');

    const parsed = parseFabricMaterialImportRows(parsedWb.matrix, []);
    expect(parsed.fatalError).toBe('');
    expect(parsed.validRows).toHaveLength(1);
    expect(parsed.validRows[0]).toMatchObject({ name: '合成纤维A', pricePerKg: 105.5 });
  });

  it('W4-A P0-1/P0-3: locates header row within first 30 rows, blocks duplicate required columns, and degrades duplicate optional columns to warnings', async () => {
    const dupRequiredMatrix: unknown[][] = [
      ['模拟外贸原料报价清单'],
      ['发布日期', '2026-10-15'],
      [''],
      ['Material Name (CN)', 'Spec', 'Fiber Key', 'Special Fiber', '含税单价(CNY/kg)', '参考价', '备注', '说明'],
      ['合成纤维甲', '60S', 'fiber_alpha', '否', '112.50', '999.00', '主备注', '副说明'],
    ];

    expect(scoreFabricMaterialSheet(dupRequiredMatrix)).toBeGreaterThan(500);
    const blocked = parseFabricMaterialImportRows(dupRequiredMatrix, []);
    expect(blocked.fatalError).toContain('含税单价(CNY/kg)');
    expect(blocked.fatalError).toContain('请保留唯一一列');

    const dupOptionalMatrix: unknown[][] = [
      ['模拟外贸原料报价清单'],
      ['发布日期', '2026-10-15'],
      [''],
      ['Material Name (CN)', 'Spec', 'Fiber Key', 'Special Fiber', '含税单价(CNY/kg)', '备注', '说明'],
      ['合成纤维甲', '60S', 'fiber_alpha', '否', '112.50', '主备注', '副说明'],
    ];
    const parsed = parseFabricMaterialImportRows(dupOptionalMatrix, []);
    expect(parsed.fatalError).toBe('');
    expect(parsed.detectedHeaderRow).toBe(4);
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings[0]).toContain('备注');
    expect(parsed.validRows).toHaveLength(1);
    expect(parsed.validRows[0]).toMatchObject({
      rowNumber: 5,
      name: '合成纤维甲',
      fiberKey: 'fiber_alpha',
      pricePerKg: 112.5,
      note: '主备注',
    });
  });
});
