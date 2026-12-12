// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GENERATED_EXPORT_EVENT,
  buildSafeCsv,
  downloadGeneratedBlob,
  formatCsvCell,
  requestGeneratedExport,
  sanitizeExportFilename,
  type GeneratedExportRequest,
} from './exportRequests';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('sanitizeExportFilename', () => {
  it('replaces Windows/macOS illegal path characters and strips control characters', () => {
    expect(sanitizeExportFilename('供应商对账单-Nordic A/S-USD-2026-01-01_2026-12-12.xlsx')).toBe(
      '供应商对账单-Nordic A_S-USD-2026-01-01_2026-12-12.xlsx',
    );
    expect(sanitizeExportFilename('a/b\\c:d*e?f"g<h>i|j.csv')).toBe('a_b_c_d_e_f_g_h_i_j.csv');
    expect(sanitizeExportFilename('报\u0000表\r\n\t名称\u007F.csv')).toBe('报表名称.csv');
  });

  it('trims leading/trailing spaces and dots, and prevents empty or punctuation-only names', () => {
    expect(sanitizeExportFilename('  ..订单台账-2026-12-12.csv..  ')).toBe('订单台账-2026-12-12.csv');
    expect(sanitizeExportFilename('   ')).toBe('export');
    expect(sanitizeExportFilename('...   ')).toBe('export');
    expect(sanitizeExportFilename('/\\:*?"<>|', '默认报表.csv')).toBe('默认报表.csv');
    expect(sanitizeExportFilename('/\\:*?"<>|.csv', '默认报表')).toBe('默认报表.csv');
    expect(sanitizeExportFilename('   .xlsx  ', '对账单')).toBe('对账单.xlsx');
    expect(sanitizeExportFilename('///', '///')).toBe('export');
  });

  it('guards Windows reserved device names and strips directory traversal separators', () => {
    expect(sanitizeExportFilename('CON.csv')).toBe('_CON.csv');
    expect(sanitizeExportFilename('nul.xlsx')).toBe('_nul.xlsx');
    const traversed = sanitizeExportFilename('../../etc/passwd.csv');
    expect(traversed).not.toContain('/');
    expect(traversed).not.toContain('\\');
    expect(traversed.endsWith('.csv')).toBe(true);
  });

  it('truncates overlong ASCII and CJK filenames while preserving extension and byte bounds', () => {
    const longAscii = sanitizeExportFilename(`${'a'.repeat(240)}.csv`);
    expect(longAscii.endsWith('.csv')).toBe(true);
    expect(longAscii.length).toBeLessThanOrEqual(120);

    const longCjk = sanitizeExportFilename(`${'供应商对账单明细'.repeat(30)}.xlsx`);
    expect(longCjk.endsWith('.xlsx')).toBe(true);
    expect(new TextEncoder().encode(longCjk).length).toBeLessThanOrEqual(180);
  });
});

describe('formatCsvCell & buildSafeCsv', () => {
  it.each([
    ['=1+1', `"'=1+1"`],
    ['=cmd|\'/c calc\'!A0', `"'=cmd|'/c calc'!A0"`],
    ['+1+1', `"'+1+1"`],
    ['+86-13800138000', `"'+86-13800138000"`],
    ['-1+1', `"'-1+1"`],
    ['-cmd|\'/c calc\'!A0', `"'-cmd|'/c calc'!A0"`],
    ['--120', `"'--120"`],
    ['-', `"'-"`],
    ['-120.', `"'-120."`],
    ['-1,23', `"'-1,23"`],
    ['-1,234.56 USD', `"'-1,234.56 USD"`],
    ['@SUM(A1:A2)', `"'@SUM(A1:A2)"`],
    ['\t=1+1', `"'\t=1+1"`],
    ['\r=1+1', `"'\r=1+1"`],
    ['\tplain', `"'\tplain"`],
    ['\rplain', `"'\rplain"`],
    [' =1+1', `"' =1+1"`],
    [' \t=cmd|\'/c calc\'!A0', `"' \t=cmd|'/c calc'!A0"`],
    ['\n+SUM(A1:A2)', `"'\n+SUM(A1:A2)"`],
    ['\u00A0@SUM(A1:A2)', `"'\u00A0@SUM(A1:A2)"`],
    ['  -2+3', `"'  -2+3"`],
    ['\t-120.50', `"'\t-120.50"`],
    [' -120.50', `"' -120.50"`],
  ])('neutralizes formula injection payload %j', (input, expected) => {
    expect(formatCsvCell(input)).toBe(expected);
  });

  it.each([
    ['-120', '"-120"'],
    ['-120.50', '"-120.50"'],
    ['-0.01', '"-0.01"'],
    ['-1,234', '"-1,234"'],
    ['-1,234.56', '"-1,234.56"'],
    ['-12,345,678.90', '"-12,345,678.90"'],
    [-120.5, '"-120.5"'],
    [0, '"0"'],
    [1234.56, '"1234.56"'],
  ])('preserves legitimate negative numbers and formatted amounts without leading quote: %j', (input, expected) => {
    expect(formatCsvCell(input)).toBe(expected);
  });

  it('handles nullish, non-finite numbers, and RFC-4180 quote/comma escaping', () => {
    expect(formatCsvCell(null)).toBe('""');
    expect(formatCsvCell(undefined)).toBe('""');
    expect(formatCsvCell(Number.NaN)).toBe('""');
    expect(formatCsvCell(Number.POSITIVE_INFINITY)).toBe('""');
    expect(formatCsvCell(Number.NEGATIVE_INFINITY)).toBe('""');
    expect(formatCsvCell('带"引号,与逗号"')).toBe('"带""引号,与逗号"""');
    expect(formatCsvCell('=HYPERLINK("http://evil","x")')).toBe('"\'=HYPERLINK(""http://evil"",""x"")"');
  });

  it('builds UTF-8 BOM + CRLF CSV with safe headers and rows', () => {
    const csv = buildSafeCsv(['编号', '金额', '备注'], [
      ['A-1', '-1,234.56', ' \t=cmd|\'/c calc\'!A0'],
      ['A-2', -88.5, '正常文本'],
    ]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv.slice(1).split('\r\n')).toEqual([
      '"编号","金额","备注"',
      '"A-1","-1,234.56","\' \t=cmd|\'/c calc\'!A0"',
      '"A-2","-88.5","正常文本"',
    ]);
  });
});

describe('downloadGeneratedBlob & requestGeneratedExport', () => {
  it('sanitizes filename in downloadGeneratedBlob automatically', () => {
    URL.createObjectURL = vi.fn(() => 'blob:safe-export');
    URL.revokeObjectURL = vi.fn();
    let capturedDownload = '';
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      capturedDownload = this.download;
    });

    downloadGeneratedBlob(new Blob(['ok']), '供应商对账单-A/S:2026*.csv', { revokeAfter: 0 });
    expect(capturedDownload).toBe('供应商对账单-A_S_2026_.csv');
  });

  it('sanitizes filename in requestGeneratedExport detail', () => {
    let detail: GeneratedExportRequest | undefined;
    const listener = (event: Event) => {
      event.preventDefault();
      detail = (event as CustomEvent<GeneratedExportRequest>).detail;
    };
    document.addEventListener(GENERATED_EXPORT_EVENT, listener);
    try {
      requestGeneratedExport({ filename: '测试/报表:2026?.csv', rowCount: 2, run: () => undefined });
      expect(detail?.filename).toBe('测试_报表_2026_.csv');
    } finally {
      document.removeEventListener(GENERATED_EXPORT_EVENT, listener);
    }
  });
});
