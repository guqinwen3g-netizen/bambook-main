import { describe, expect, it } from 'vitest';
import {
  decodeCsvBytes,
  parseCsvText,
  parseOrderImportRows,
  parseSpreadsheetDate,
  parseSpreadsheetNumber,
} from './orderExcelImport';
import { safeSheetCell } from '../pages/modules/ModuleWorkbench';

describe('Wave B Step 4: non-standard ERP Excel/CSV fuzzing & encoding hardening', () => {
  it('decodes UTF-16 LE BOM, UTF-16 BE BOM, UTF-8 BOM and GBK/GB18030 CSV streams without mojibake', () => {
    const sample = '客户名称,PO号,品名,款号,数量,单价\n青屿服饰,PO-2026-01,全棉斜纹衬衫,ST-001,120,18.50\n';
    // UTF-8 with BOM
    const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from(sample, 'utf8')]);
    expect(decodeCsvBytes(utf8Bom)).toContain('青屿服饰');
    expect(decodeCsvBytes(utf8Bom).startsWith('\uFEFF')).toBe(false);

    // UTF-16 LE with BOM (Excel Unicode Text export)
    const leBuf = Buffer.from(sample, 'utf16le');
    const utf16Le = new Uint8Array(2 + leBuf.length);
    utf16Le[0] = 0xff;
    utf16Le[1] = 0xfe;
    utf16Le.set(leBuf, 2);
    expect(decodeCsvBytes(utf16Le)).toContain('全棉斜纹衬衫');
    expect(parseCsvText(decodeCsvBytes(utf16Le))[1][2]).toBe('全棉斜纹衬衫');

    // UTF-16 BE with BOM
    const utf16Be = new Uint8Array(2 + leBuf.length);
    utf16Be[0] = 0xfe;
    utf16Be[1] = 0xff;
    for (let i = 0; i < leBuf.length; i += 2) {
      utf16Be[2 + i] = leBuf[i + 1];
      utf16Be[2 + i + 1] = leBuf[i];
    }
    expect(decodeCsvBytes(utf16Be)).toContain('青屿服饰');
    expect(parseCsvText(decodeCsvBytes(utf16Be))[1][1]).toBe('PO-2026-01');
  });

  it('handles zero-width invisible chars, fullwidth digits/punctuation, delayed header at row 15, and summary rows', () => {
    expect(parseSpreadsheetNumber('１，２３４．５０\u200B', '数量').value).toBe(1234.5);
    expect(parseSpreadsheetNumber('\uFEFFUSD 18.50\u200C', '单价').value).toBe(18.5);
    expect(parseSpreadsheetDate('２０２６／１２／３１\u200B', '交期').value).toBe('2026-12-31');

    // Build a messy 20-row ERP sheet: 14 banner/blank rows, header on row 15, zero-width chars in cells, trailing Grand Total
    const matrix: unknown[][] = [];
    for (let i = 0; i < 14; i++) {
      matrix.push(i === 0 ? ['BUYER PURCHASE ORDER SUMMARY', 'BUYER PURCHASE ORDER SUMMARY', 'BUYER PURCHASE ORDER SUMMARY'] : ['', '', '']);
    }
    matrix.push(['Buyer', 'PO#', 'Description', 'Style No.', 'Qty', 'Unit Price (USD)', 'Ship Date', 'Season']);
    matrix.push(['Nordic\u200B Wear', '\uFEFF4500160585\u200C', 'Cotton Twill Shirt', 'ST\u200D-100', '１，０００', '$18.50', '2026-12-31', 'SS27']);
    matrix.push(['Grand Total', '', '', '', 1000, '', '', '']);
    matrix.push(['合计', '', '', '', 1000, '', '', '']);

    const res = parseOrderImportRows(matrix, {
      state: {
        customers: [{ id: 'c-1', name: 'Nordic Wear', code: 'NW-01', currency: 'USD', terms: 'T/T 30', incoterm: 'FOB Shanghai', country: 'SE', city: 'Stockholm', industry: 'Apparel', owner: 'Rep', ownerId: 'u-1', grade: 'A', categories: 'Garment', creditLimit: 0, since: '' }],
        orders: [],
        market: { relations: [], suppliers: [], products: [], quotations: [], seasons: [], trends: [], shows: [], campaigns: [] },
      } as any,
      members: [{ id: 'u-1', name: 'Rep', active: true }] as any,
      defaultOwnerId: 'u-1',
    });

    expect(res.fatalError).toBe('');
    expect(res.diagnostics.detectedHeaderRow).toBe(15);
    expect(res.skippedSummaryRows).toBe(2);
    expect(res.validGroups).toHaveLength(1);
    expect(res.validGroups[0].poNumber).toBe('4500160585');
    expect(res.validGroups[0].payload.lines[0].style).toBe('ST-100');
    expect(res.validGroups[0].payload.lines[0].qty).toBe(1000);
    expect(res.validGroups[0].payload.lines[0].price).toBe(18.5);
  });

  it('rejects malformed RFC 4180 CSV quotes cleanly and neutralizes Excel formula cells on export', () => {
    expect(() => parseCsvText('a,b\n"unclosed,1')).toThrow();
    expect(() => parseCsvText('a,b\n"ok"bad,1')).toThrow();
    expect(safeSheetCell("=CMD|'/c calc'!A0")).toBe("'=CMD|'/c calc'!A0");
    expect(safeSheetCell('  +SUM(A1:A5)')).toBe("'  +SUM(A1:A5)");
    expect(safeSheetCell('-2+3')).toBe("'-2+3");
    expect(safeSheetCell('-1,234.50')).toBe('-1,234.50');
    expect(safeSheetCell(-99.5)).toBe(-99.5);
  });
});
