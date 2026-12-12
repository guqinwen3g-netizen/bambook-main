import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistContext } from '../../../../server/src/shared/mistWorkspace';
import type { FabricCostMaterial } from '../../../../server/src/shared/mistFabricCosting';
import {
  buildFabricMaterialTemplateWorkbook,
  MATERIAL_TEMPLATE_HEADERS,
  parseFabricMaterialImportRows,
  parseSpreadsheetMatrix,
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
});
