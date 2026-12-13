// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getByLabelText, getByRole } from '@testing-library/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { inflateRawSync, deflateRawSync } from 'node:zlib';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { platformBusinessDate } from '../../../../server/src/shared/mistPlatform';
import { ensureEnglishCatalogue } from '../../../../services/interfaceLanguage';
import { writeDevice } from '../runtime/devicePreferences';
import { Nav } from '../nav';
import { GENERATED_EXPORT_EVENT, type GeneratedExportRequest } from '../runtime/exportRequests';
import {
  MAX_SPREADSHEET_COLS,
  MAX_SPREADSHEET_FILE_BYTES,
  MAX_SPREADSHEET_ROWS,
  computeCompactSheetBounds,
  parseSpreadsheetDate,
  parseSpreadsheetMatrix,
  parseSpreadsheetWorkbook,
  readBrowserSpreadsheetFile,
} from '../runtime/orderExcelImport';

const workspaceStore = vi.hoisted(() => ({
  value: null as any,
  run: vi.fn(),
}));

vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => workspaceStore.value }));
vi.mock('../runtime/auth', () => {
  const useMistSession = () => ({ hasPermission: () => true });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

import { buildModuleXlsxFile, downloadModuleCsv, safeSheetCell } from '../pages/modules/ModuleWorkbench';
import { FinancePage, parseMistReceiptCsv, parseMistReceiptCsvBytes } from '../pages/FinancePage';
import {
  BaseDataImportButton,
  downloadBaseDataTemplate,
  formatBaseDataImportError,
  parseImportTable,
} from '../pages/modules/BaseDataImport';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function readBlobAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsArrayBuffer(blob);
  });
}

/**
 * Patch `xl/worksheets/sheet1.xml` inside a real XLSX ZIP buffer to declare a huge
 * Excel column-styled `<dimension ref="A1:Z1048576"/>` while keeping `<sheetData>` sparse.
 */
function patchXlsxSheetDimension(xlsxBytes: Uint8Array, targetEntry: string, newDimension: string): Uint8Array {
  // Minimal ZIP parser/rewriter for store/deflate entries in standard SheetJS output.
  const view = new DataView(xlsxBytes.buffer, xlsxBytes.byteOffset, xlsxBytes.byteLength);
  let eocd = -1;
  for (let i = xlsxBytes.length - 22; i >= Math.max(0, xlsxBytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Invalid ZIP: missing EOCD');
  const cdCount = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);

  type Entry = {
    name: Uint8Array;
    nameStr: string;
    method: number;
    crc: number;
    uncompSize: number;
    data: Uint8Array;
    flags: number;
    modTime: number;
    modDate: number;
  };
  const entries: Entry[] = [];
  let pos = cdOffset;
  const dec = new TextDecoder();
  for (let i = 0; i < cdCount; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) throw new Error('Invalid ZIP CD entry');
    const flags = view.getUint16(pos + 8, true);
    const method = view.getUint16(pos + 10, true);
    const modTime = view.getUint16(pos + 12, true);
    const modDate = view.getUint16(pos + 14, true);
    const crc = view.getUint32(pos + 16, true);
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = xlsxBytes.slice(pos + 46, pos + 46 + nameLen);
    const nameStr = dec.decode(name);
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    let rawData = xlsxBytes.slice(dataStart, dataStart + compSize);
    let outCrc = crc;
    let outUncompSize = uncompSize;
    let outMethod = method;

    if (nameStr === targetEntry) {
      const xmlBuf = method === 8 ? inflateRawSync(rawData) : Buffer.from(rawData);
      const xmlStr = xmlBuf.toString('utf8');
      const patchedXml = xmlStr.replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="${newDimension}"/>`);
      if (!patchedXml.includes(`<dimension ref="${newDimension}"/>`)) {
        throw new Error(`Failed to patch dimension in ${targetEntry}`);
      }
      const patchedBuf = Buffer.from(patchedXml, 'utf8');
      outUncompSize = patchedBuf.length;
      outCrc = crc32(patchedBuf);
      outMethod = 8;
      rawData = new Uint8Array(deflateRawSync(patchedBuf));
    }

    entries.push({
      name,
      nameStr,
      method: outMethod,
      crc: outCrc,
      uncompSize: outUncompSize,
      data: rawData,
      flags,
      modTime,
      modDate,
    });
    pos += 46 + nameLen + extraLen + commentLen;
  }

  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const lh = new Uint8Array(30 + e.name.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, e.flags, true);
    lv.setUint16(8, e.method, true);
    lv.setUint16(10, e.modTime, true);
    lv.setUint16(12, e.modDate, true);
    lv.setUint32(14, e.crc, true);
    lv.setUint32(18, e.data.length, true);
    lv.setUint32(22, e.uncompSize, true);
    lv.setUint16(26, e.name.length, true);
    lv.setUint16(28, 0, true);
    lh.set(e.name, 30);
    localParts.push(lh, e.data);

    const ch = new Uint8Array(46 + e.name.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, e.flags, true);
    cv.setUint16(10, e.method, true);
    cv.setUint16(12, e.modTime, true);
    cv.setUint16(14, e.modDate, true);
    cv.setUint32(16, e.crc, true);
    cv.setUint32(20, e.data.length, true);
    cv.setUint32(24, e.uncompSize, true);
    cv.setUint16(28, e.name.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    ch.set(e.name, 46);
    cdParts.push(ch);

    offset += lh.length + e.data.length;
  }

  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const total = offset + cdSize + end.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...localParts, ...cdParts, end]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

beforeEach(() => {
  writeDevice('locale', 'zh-CN');
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return true;
    },
  }));
});

afterEach(() => {
  writeDevice('locale', 'zh-CN');
  workspaceStore.run.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('P1-3: ModuleWorkbench CSV & XLSX formula injection hardening', () => {
  it('downloadModuleCsv neutralizes leading-whitespace formula payloads while preserving valid negative amounts', async () => {
    let capturedRequest: GeneratedExportRequest | null = null;
    const listener = (event: Event) => {
      event.preventDefault();
      capturedRequest = (event as CustomEvent<GeneratedExportRequest>).detail;
    };
    document.addEventListener(GENERATED_EXPORT_EVENT, listener);

    let downloadedBlob: Blob | null = null;
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      downloadedBlob = blob as Blob;
      return 'blob:w34-csv';
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    try {
      downloadModuleCsv(
        '导出报表.csv',
        ['备注', '合法负数', '千分位负数', '非法负数', '前导空白绕过'],
        [
          [' =cmd|\'/c calc\'!A0', '-123.45', '-1,234.50', '-1.2.3', '\n=1+1'],
          [' -1+1', -0.0375, '-12,345,678.90', '-1,23', '\r\n+1+1'],
          ['\t=1+1', '-0.0375', ' -120.50', '@SUM(1)', '\u00A0=HYPERLINK("http://evil","x")'],
        ],
      );
      expect(capturedRequest).not.toBeNull();
      await capturedRequest!.run();
      expect(downloadedBlob).not.toBeNull();
      const rawBytes = new Uint8Array(await readBlobAsArrayBuffer(downloadedBlob!));
      expect([rawBytes[0], rawBytes[1], rawBytes[2]]).toEqual([0xef, 0xbb, 0xbf]);
      const csvText = new TextDecoder('utf-8', { ignoreBOM: true }).decode(rawBytes);
      expect(csvText).toBe(
        '\uFEFF' +
          [
            '"备注","合法负数","千分位负数","非法负数","前导空白绕过"',
            `"' =cmd|'/c calc'!A0","-123.45","-1,234.50","'-1.2.3","'\n=1+1"`,
            `"' -1+1","-0.0375","-12,345,678.90","'-1,23","'\r\n+1+1"`,
            `"'\t=1+1","-0.0375","' -120.50","'@SUM(1)","'\u00A0=HYPERLINK(""http://evil"",""x"")"`,
          ].join('\r\n'),
      );
    } finally {
      document.removeEventListener(GENERATED_EXPORT_EVENT, listener);
    }
  });

  it('safeSheetCell & buildModuleXlsxFile block leading-whitespace formulas in headers/body and keep valid negative numbers', async () => {
    expect(safeSheetCell(' =HYPERLINK("http://evil")')).toBe(`' =HYPERLINK("http://evil")`);
    expect(safeSheetCell('\n=1+1')).toBe(`'\n=1+1`);
    expect(safeSheetCell(' -1+1')).toBe(`' -1+1`);
    expect(safeSheetCell('\t=1+1')).toBe(`'\t=1+1`);
    expect(safeSheetCell('\r\n+1+1')).toBe(`'\r\n+1+1`);
    expect(safeSheetCell('@SUM(1)')).toBe(`'@SUM(1)`);
    expect(safeSheetCell('-1.2.3')).toBe(`'-1.2.3`);
    expect(safeSheetCell(' -1,234.50')).toBe(`' -1,234.50`);
    expect(safeSheetCell('-1,234.50')).toBe('-1,234.50');
    expect(safeSheetCell('-123.45')).toBe('-123.45');
    expect(safeSheetCell('-0.0375')).toBe('-0.0375');
    expect(safeSheetCell(-123.45)).toBe(-123.45);
    expect(safeSheetCell(Number.NaN)).toBe('');
    expect(safeSheetCell(Number.POSITIVE_INFINITY)).toBe('');

    const file = await buildModuleXlsxFile('安全导出:2026*.xlsx', [
      {
        name: '明细',
        headers: [' =HEADER', '千分位负数', '非法负数', '前导换行公式', '纯数字'],
        rows: [
          [' =cmd', '-1,234.50', '-1.2.3', '\n=1+1', -88.5],
          [' -1+1', '-0.0375', '\r\n+1+1', '@SUM(A1:A2)', Number.NaN],
        ],
      },
    ]);
    expect(file.name).toBe('安全导出_2026_.xlsx');
    const wb = XLSX.read(new Uint8Array(await readBlobAsArrayBuffer(file)), { type: 'array' });
    const ws = wb.Sheets['明细'];
    expect(ws.A1.v).toBe("' =HEADER");
    expect(ws.A2.v).toBe("' =cmd");
    expect(ws.B2.v).toBe('-1,234.50');
    expect(ws.C2.v).toBe("'-1.2.3");
    expect(ws.D2.v).toBe("'\n=1+1");
    expect(ws.E2).toMatchObject({ t: 'n', v: -88.5 });
    expect(ws.A3.v).toBe("' -1+1");
    expect(ws.B3.v).toBe('-0.0375');
    expect(ws.C3.v).toBe("'\r\n+1+1");
    expect(ws.D3.v).toBe("'@SUM(A1:A2)");
    expect(ws.E3?.v || '').toBe('');
  });
});

describe('P1-4: FinancePage domestic online-banking GB18030/GBK CSV import', () => {
  // GB18030/GBK bytes for:
  // 日期,付款方,金额,币种,附言,,\r\n
  // 2026/10/15,博远,"1,250.50",CNY,货款,, \r\n
  // 2026-10-16 14:30:00,博远,800,USD,TT-01,\r\n
  // 20261017,博远,500.25,EUR,,\r\n
  const gb18030BankCsvBytes = new Uint8Array([
    // 日期,付款方,金额,币种,附言,,\r\n
    0xc8, 0xd5, 0xc6, 0xda, 0x2c,
    0xb8, 0xb6, 0xbf, 0xee, 0xb7, 0xbd, 0x2c,
    0xbd, 0xf0, 0xb6, 0xee, 0x2c,
    0xb1, 0xd2, 0xd6, 0xd6, 0x2c,
    0xb8, 0xbd, 0xd1, 0xd4, 0x2c, 0x2c, 0x0d, 0x0a,
    // 2026/10/15,博远,"1,250.50",CNY,货款,, \r\n
    ...new TextEncoder().encode('2026/10/15,'),
    0xb2, 0xa9, 0xd4, 0xb6,
    ...new TextEncoder().encode(',"1,250.50",CNY,'),
    0xbb, 0xf5, 0xbf, 0xee,
    ...new TextEncoder().encode(',, \r\n'),
    // 2026-10-16 14:30:00,博远,800,USD,TT-01,\r\n
    ...new TextEncoder().encode('2026-10-16 14:30:00,'),
    0xb2, 0xa9, 0xd4, 0xb6,
    ...new TextEncoder().encode(',800,USD,TT-01,\r\n'),
    // 20261017,博远,500.25,EUR,,\r\n
    ...new TextEncoder().encode('20261017,'),
    0xb2, 0xa9, 0xd4, 0xb6,
    ...new TextEncoder().encode(',500.25,EUR,,\r\n'),
  ]);

  it('decodes GB18030/GBK & UTF-8 BOM bank CSVs, normalizes dates, and ignores trailing empty comma columns', () => {
    expect(new TextDecoder('utf-8').decode(gb18030BankCsvBytes)).toContain('\uFFFD');
    const parsedGb = parseMistReceiptCsvBytes(gb18030BankCsvBytes);
    expect(parsedGb).toEqual([
      { date: '2026-10-15', payer: '博远', amount: 1250.5, currency: 'CNY', ref: '货款' },
      { date: '2026-10-16', payer: '博远', amount: 800, currency: 'USD', ref: 'TT-01' },
      { date: '2026-10-17', payer: '博远', amount: 500.25, currency: 'EUR', ref: '' },
    ]);

    const utf8WithBom = new Uint8Array([
      0xef,
      0xbb,
      0xbf,
      ...new TextEncoder().encode(
        '交易日期,对方户名,金额,币种,摘要,\r\n2026/5/2,浙江外贸,300.00,CNY,定金,  \r\n\'2026.10.18,Nordic AB,999.99,USD,INV-1\r\n',
      ),
    ]);
    expect(parseMistReceiptCsvBytes(utf8WithBom)).toEqual([
      { date: '2026-05-02', payer: '浙江外贸', amount: 300, currency: 'CNY', ref: '定金' },
      { date: '2026-10-18', payer: 'Nordic AB', amount: 999.99, currency: 'USD', ref: 'INV-1' },
    ]);
  });

  it('strictly rejects invalid bank dates, non-empty extra columns, missing columns, and >16 MiB CSV', () => {
    for (const badRow of [
      '2026/02/30,客户,100,CNY,附言',
      '20260230,客户,100,CNY,附言',
      '2026-10-15 25:00:00,客户,100,CNY,附言',
      '12340506,客户,100,CNY,附言',
      '46310,客户,100,CNY,附言',
      ',客户,100,CNY,附言',
      '2026/10/15,客户,100,CNY,附言,意外多余非空列',
      '2026/10/15,客户,100,CNY',
    ]) {
      expect(() => parseMistReceiptCsv(`日期,付款方,金额,币种,附言\n${badRow}`), badRow).toThrow('第 2 行');
    }

    const oversized = new Uint8Array(MAX_SPREADSHEET_FILE_BYTES + 1);
    expect(() => parseMistReceiptCsvBytes(oversized)).toThrow('16 MB');
  });

  it('uploads a GB18030 bank CSV file through FinancePage input without mojibake', async () => {
    const today = platformBusinessDate(new Date());
    let serial = 0;
    const ctx = { id: () => `w34-${++serial}`, actorName: '财务', actorId: 'finance', now: new Date().toISOString() };
    const state = createMistState(ctx, 'empty');
    state.receipts = [
      { id: 'r1', code: 'R-1', date: today, payer: '示例客户', amount: 10, remaining: 10, currency: 'CNY', ref: 'init', state: 'unmatched' },
    ];
    workspaceStore.value = {
      state,
      workspace: { id: 'ws-w34' },
      loading: false,
      saving: false,
      pending: null,
      error: '',
      refresh: vi.fn(),
      recover: vi.fn(),
      run: workspaceStore.run,
    };

    const host = document.createElement('div');
    document.body.append(host);
    const root: Root = createRoot(host);
    try {
      act(() => {
        root.render(
          <MistRoot>
            <ToastProvider>
              <Nav.Provider value={{ route: { view: 'payment-vouchers' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
                <FinancePage />
              </Nav.Provider>
            </ToastProvider>
          </MistRoot>,
        );
      });

      const file = new File([gb18030BankCsvBytes], 'cmb-bank-gbk.csv', { type: 'text/csv' });
      (file as any).arrayBuffer = async () =>
        gb18030BankCsvBytes.buffer.slice(gb18030BankCsvBytes.byteOffset, gb18030BankCsvBytes.byteOffset + gb18030BankCsvBytes.byteLength);
      const picker = getByLabelText(host, '银行流水文件') as HTMLInputElement;
      Object.defineProperty(picker, 'files', { configurable: true, value: [file] });

      await act(async () => {
        picker.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 25));
      });

      const dialog = getByRole(document.body, 'dialog', { name: '导入银行流水' });
      expect(dialog.textContent).toContain('博远');
      expect(dialog.textContent).toContain('货款');
      expect(dialog.textContent).toContain('2026-10-15');
      expect(dialog.textContent).toContain('2026-10-16');
      expect(dialog.textContent).toContain('2026-10-17');
      expect(dialog.textContent).toContain('确认导入 3 笔');
      expect(dialog.textContent).not.toContain('\uFFFD');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});

describe('P1-5: Sparse million-row workbook OOM guard & 16 MiB file limit', () => {
  it('supports compact YYYYMMDD dates and rejects invalid calendar dates in parseSpreadsheetDate', () => {
    expect(parseSpreadsheetDate('20261015', '日期')).toEqual({ value: '2026-10-15' });
    expect(parseSpreadsheetDate('20261015 14:30:00', '日期')).toEqual({ value: '2026-10-15' });
    expect(parseSpreadsheetDate(20261015, '日期')).toEqual({ value: '2026-10-15' });
    expect(parseSpreadsheetDate('20260230', '日期').error).toContain('不是有效的日历日期');
    expect(parseSpreadsheetDate('20261015 25:00:00', '日期').error).toBeTruthy();
    expect(parseSpreadsheetDate('12340506', '日期').error).toBeTruthy();
  });

  it('rejects files over 16 MiB before reading or invoking XLSX.read', async () => {
    const oversizedBytes = new Uint8Array(MAX_SPREADSHEET_FILE_BYTES + 1);
    await expect(parseSpreadsheetWorkbook(oversizedBytes, 'huge.xlsx')).rejects.toThrow('16 MB');
    await expect(parseSpreadsheetMatrix(oversizedBytes, 'huge.xlsx')).rejects.toThrow('16 MB');

    const fakeHugeFile = {
      name: 'huge.xlsx',
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: MAX_SPREADSHEET_FILE_BYTES + 1,
      arrayBuffer: vi.fn(),
    } as unknown as File;
    await expect(readBrowserSpreadsheetFile(fakeHugeFile)).rejects.toThrow('16 MB');
    expect(fakeHugeFile.arrayBuffer).not.toHaveBeenCalled();
  });

  it('tightens sparse A1:Z1048576 workbook !ref without OOM and preserves all legitimate rows', async () => {
    const wb = XLSX.utils.book_new();
    const rows: unknown[][] = [['客户名称*', '结算币种*', '合作起始日']];
    for (let i = 1; i <= 1200; i++) {
      rows.push([`客户-${i}`, 'USD', '2026-10-15']);
    }
    const ws = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, '客户清单');
    const normalBytes = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);
    const sparseMillionRowBytes = patchXlsxSheetDimension(normalBytes, 'xl/worksheets/sheet1.xml', 'A1:Z1048576');

    // Confirm the raw XLSX truly declares A1:Z1048576 before our compaction runs.
    const rawWb = XLSX.read(sparseMillionRowBytes, { type: 'array' });
    expect(rawWb.Sheets['客户清单']['!ref']).toBe('A1:Z1048576');

    const started = performance.now();
    const parsedWb = await parseSpreadsheetWorkbook(sparseMillionRowBytes, 'styled-columns.xlsx');
    const elapsedMs = performance.now() - started;

    expect(parsedWb.activeSheet).toBe('客户清单');
    expect(parsedWb.matrix).toHaveLength(1201); // header + 1200 rows, zero truncation & NOT 1,048,576!
    expect(parsedWb.matrix[1200]).toEqual(['客户-1200', 'USD', '2026-10-15']);
    expect(elapsedMs).toBeLessThan(2000);

    const matrix = await parseSpreadsheetMatrix(sparseMillionRowBytes, 'styled-columns.xlsx');
    expect(matrix).toHaveLength(1201);
  });

  it('ignores blank stub cells at row 1,048,576 and flags genuinely overflowing non-empty cells', () => {
    const sparseSheet: Record<string, unknown> = {
      '!ref': 'A1:Z1048576',
      A1: { t: 's', v: '品名' },
      B1: { t: 's', v: '数量' },
      A2: { t: 's', v: '羊毛大衣' },
      B2: { t: 'n', v: 0 },
      Z1048576: { t: 'z' },
      Y1048576: { t: 's', v: '   ' },
    };
    expect(computeCompactSheetBounds(XLSX.utils.decode_cell, sparseSheet)).toEqual({
      maxRow: 1,
      maxCol: 1,
      hasOverflowRow: false,
      hasOverflowCol: false,
    });

    const overflowRowSheet: Record<string, unknown> = {
      '!ref': `A1:A${MAX_SPREADSHEET_ROWS + 5}`,
      A1: { t: 's', v: 'header' },
      [`A${MAX_SPREADSHEET_ROWS + 5}`]: { t: 's', v: 'stray' },
    };
    expect(computeCompactSheetBounds(XLSX.utils.decode_cell, overflowRowSheet)).toMatchObject({
      hasOverflowRow: true,
      hasOverflowCol: false,
    });

    const overflowColRef = `${XLSX.utils.encode_col(MAX_SPREADSHEET_COLS + 1)}1`;
    const overflowColSheet: Record<string, unknown> = {
      '!ref': `A1:${overflowColRef}`,
      A1: { t: 's', v: 'header' },
      [overflowColRef]: { t: 's', v: 'stray-col' },
    };
    expect(computeCompactSheetBounds(XLSX.utils.decode_cell, overflowColSheet)).toMatchObject({
      hasOverflowRow: false,
      hasOverflowCol: true,
    });
  });

  it('avoids eagerly expanding large irrelevant sheets during multi-sheet scoring and materializes lazily on selectSheet', async () => {
    const wb = XLSX.utils.book_new();
    const orderSheet = XLSX.utils.aoa_to_sheet([
      ['客户名/编号', '品名', '款号/品号', '数量', '单价'],
      ['C-001', '风衣', 'ST-01', 100, 35],
    ]);
    const bigAuxRows: unknown[][] = [['字典项', '说明']];
    for (let i = 1; i <= 250; i++) bigAuxRows.push([`ITEM-${i}`, `辅助说明-${i}`]);
    const bigAuxSheet = XLSX.utils.aoa_to_sheet(bigAuxRows);
    XLSX.utils.book_append_sheet(wb, bigAuxSheet, '大辅助表');
    XLSX.utils.book_append_sheet(wb, orderSheet, '订单明细');
    const bytes = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);

    const sheetToJsonSpy = vi.spyOn(XLSX.utils, 'sheet_to_json');
    const parsedWb = await parseSpreadsheetWorkbook(bytes, 'multi-lazy.xlsx');
    expect(parsedWb.activeSheet).toBe('订单明细');
    expect(parsedWb.matrix).toHaveLength(2);
    // Only the small active sheet was converted via sheet_to_json; the 251-row auxiliary sheet was scored from sparse preview.
    expect(sheetToJsonSpy).toHaveBeenCalledTimes(1);

    // Lazily materialize only when explicitly requested via selectSheet
    const auxMatrix = parsedWb.selectSheet('大辅助表');
    expect(auxMatrix).toHaveLength(251);
    expect(sheetToJsonSpy).toHaveBeenCalledTimes(2);
    // Subsequent access uses cache
    expect(parsedWb.selectSheet('大辅助表')).toBe(auxMatrix);
    expect(sheetToJsonSpy).toHaveBeenCalledTimes(2);
  });
});

describe('P1-5: BaseDataImport invalid date interception, template download & EN i18n', () => {
  it('never silently clears invalid dates to empty string and records explicit row-level date issues', () => {
    const parsed = parseImportTable(
      'customer',
      [
        ['客户名称*', '结算币种*', '合作起始日'],
        ['客户A', 'USD', new Date('invalid')],
        ['客户B', 'EUR', Number.NaN],
        ['客户C', 'CNY', '2026-02-30'],
        ['客户D', 'CNY', '待定'],
        ['客户E', 'USD', '20261015'],
        ['客户F', 'USD', ''],
      ],
      'customers.xlsx',
    );
    expect(parsed.rows).toEqual([
      { name: '客户A', currency: 'USD', since: 'Invalid Date', __row: '2' },
      { name: '客户B', currency: 'EUR', since: 'NaN', __row: '3' },
      { name: '客户C', currency: 'CNY', since: '2026-02-30', __row: '4' },
      { name: '客户D', currency: 'CNY', since: '待定', __row: '5' },
      { name: '客户E', currency: 'USD', since: '2026-10-15', __row: '6' },
      { name: '客户F', currency: 'USD', since: '', __row: '7' },
    ]);
    expect(parsed.invalidDates.map(item => ({ row: item.row, field: item.field, value: item.value }))).toEqual([
      { row: 2, field: 'since', value: 'Invalid Date' },
      { row: 3, field: 'since', value: 'NaN' },
      { row: 4, field: 'since', value: '2026-02-30' },
      { row: 5, field: 'since', value: '待定' },
    ]);
  });

  it('blocks submission in BaseDataImportButton when dates are invalid and handles template download via Blob with error guard', async () => {
    workspaceStore.value = { pending: null, run: workspaceStore.run };
    let capturedBlob: Blob | null = null;
    let capturedFilename = '';
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      capturedBlob = blob as Blob;
      return 'blob:template';
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      capturedFilename = this.download;
    });

    const tplBlob = await downloadBaseDataTemplate('customer');
    expect(capturedBlob).toBe(tplBlob);
    expect(capturedFilename).toBe('客户导入模板.xlsx');
    const tplWb = XLSX.read(new Uint8Array(await readBlobAsArrayBuffer(tplBlob)), { type: 'array' });
    expect(tplWb.SheetNames).toEqual(['客户', '填写说明']);

    const host = document.createElement('div');
    document.body.append(host);
    const root: Root = createRoot(host);
    try {
      act(() => {
        root.render(
          <MistRoot>
            <ToastProvider>
              <BaseDataImportButton kind="openingReceivable" />
            </ToastProvider>
          </MistRoot>,
        );
      });

      await act(async () => {
        getByRole(host, 'button', { name: '批量导入' }).click();
      });
      const drawer = getByRole(document.body, 'dialog');

      // Upload a CSV containing an invalid calendar date
      const badCsv = new File(
        ['客户*,原发票号*,开票日期*,到期日*,币种*,未收余额*\nCUS-1,CI-001,2026-02-30,2026-10-15,USD,1000\n'],
        'bad-dates.csv',
        { type: 'text/csv' },
      );
      const input = drawer.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, 'files', { configurable: true, value: [badCsv] });
      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 25));
      });

      expect(drawer.textContent).toContain('存在 1 处无效日期');
      expect(drawer.textContent).toContain('第 2 行');
      expect(drawer.textContent).toContain('2026-02-30');
      const importBtn = getByRole(drawer, 'button', { name: '导入 1 行' }) as HTMLButtonElement;
      expect(importBtn.disabled).toBe(true);
      await act(async () => {
        importBtn.click();
      });
      expect(workspaceStore.run).not.toHaveBeenCalled();

      // Template download failure must surface in banner rather than throwing unhandled rejection
      URL.createObjectURL = vi.fn(() => {
        throw new Error('模拟下载失败');
      });
      await act(async () => {
        getByRole(drawer, 'button', { name: '下载期初应收模板' }).click();
        await new Promise(resolve => setTimeout(resolve, 25));
      });
      expect(drawer.textContent).toContain('模拟下载失败');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('localizes BaseDataImportButton trigger, invalid date banner, multi-line server errors, and 16 MiB / bank CSV errors in en-US with zero Chinese remnants', async () => {
    await ensureEnglishCatalogue();
    writeDevice('locale', 'en-US');
    workspaceStore.value = { pending: null, run: workspaceStore.run };
    const HAS_ZH = /[\u4e00-\u9fff]/;

    // 16 MiB gate & bank CSV errors in en-US
    await expect(parseSpreadsheetWorkbook(new Uint8Array(MAX_SPREADSHEET_FILE_BYTES + 1), 'big.xlsx')).rejects.toThrow(
      /16 MB/,
    );
    try {
      await parseSpreadsheetWorkbook(new Uint8Array(MAX_SPREADSHEET_FILE_BYTES + 1), 'big.xlsx');
    } catch (err) {
      expect(HAS_ZH.test((err as Error).message), (err as Error).message).toBe(false);
    }
    try {
      parseMistReceiptCsv('date,payer,amount,currency,ref\n2026-02-30,ACME,100,USD,REF');
    } catch (err) {
      expect(HAS_ZH.test((err as Error).message), (err as Error).message).toBe(false);
    }

    const host = document.createElement('div');
    document.body.append(host);
    const root: Root = createRoot(host);
    try {
      act(() => {
        root.render(
          <MistRoot>
            <ToastProvider>
              <BaseDataImportButton kind="openingReceivable" />
            </ToastProvider>
          </MistRoot>,
        );
      });

      // L137 trigger button must be localized (never raw Chinese "批量导入")
      const triggerBtn = getByRole(host, 'button');
      expect(HAS_ZH.test(triggerBtn.textContent || ''), triggerBtn.textContent || '').toBe(false);
      expect(triggerBtn.textContent).toMatch(/import/i);

      await act(async () => {
        triggerBtn.click();
      });
      const drawer = getByRole(document.body, 'dialog');
      expect(HAS_ZH.test(drawer.textContent || ''), drawer.textContent || '').toBe(false);

      // Upload a CSV with invalid date -> banner title, file row count & row error line all 100% English
      const badCsv = new File(
        ['客户*,原发票号*,开票日期*,到期日*,币种*,未收余额*\nCUS-1,CI-001,2026-02-30,2026-10-15,USD,1000\n'],
        'bad-dates-en.csv',
        { type: 'text/csv' },
      );
      const input = drawer.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, 'files', { configurable: true, value: [badCsv] });
      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 25));
      });
      expect(drawer.textContent).toContain('Row 2: Invoice date "2026-02-30" is not a valid calendar date');
      expect(HAS_ZH.test(drawer.textContent || ''), drawer.textContent || '').toBe(false);

      // Multi-line dynamic validation error helper translates line-by-line with zero Chinese remnants
      const serverErr = [
        '导入未执行，共 3 行不通过（行号按表格计，第 1 行为表头）：',
        '第 2 行：开票日期须为 YYYY-MM-DD',
        '第 3 行：客户名称、结算币种未填写',
        '第 4 行：供应商“SUP-99”不存在，请先导入供应商',
        '……另有 2 行',
      ].join('\n');
      const formatted = formatBaseDataImportError(serverErr);
      expect(formatted).toContain('Row 2: Invoice date');
      expect(formatted).toContain('SUP-99');
      expect(HAS_ZH.test(formatted), formatted).toBe(false);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
