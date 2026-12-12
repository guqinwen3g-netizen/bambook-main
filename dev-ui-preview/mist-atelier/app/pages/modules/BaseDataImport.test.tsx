// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getByLabelText, getByRole } from '@testing-library/dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { MistRoot, ToastProvider } from '../../../../../components/mist';

const workspaceMock = vi.hoisted(() => ({
  pending: null as any,
  run: vi.fn(),
}));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => workspaceMock }));

import { BaseDataImportButton, decodeCsvBytes, parseImportTable, readImportFile } from './BaseDataImport';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('基础资料导入解析', () => {
  it('按表头对应字段，忽略未知列，跳过空行并保留原行号，日期转 YYYY-MM-DD', () => {
    const parsed = parseImportTable('customer', [
      ['客户名称*', '结算币种*', '合作起始日', '备注栏'],
      ['Nordic', 'USD', new Date(2023, 2, 1), 'x'],
      ['', '', '', ''],
      ['博远', 'CNY', '', ''],
    ], 'a.xlsx');
    expect(parsed.ignored).toEqual(['备注栏']);
    expect(parsed.missing).toEqual([]);
    expect(parsed.rows).toEqual([{ name: 'Nordic', currency: 'USD', since: '2023-03-01', __row: '2' }, { name: '博远', currency: 'CNY', since: '', __row: '4' }]);
  });
  it('缺少必填列时列出', () => {
    expect(parseImportTable('supplier', [['供应商名称'], ['甲']]).missing).toEqual(['供应商类型']);
  });
  it('兼容 UTF-8（带/不带 BOM）并自动回退解码中文 Excel 的 GBK/GB18030 CSV', async () => {
    const utf8Text = '客户名称*,结算币种*\n博远纺织,CNY\n';
    const utf8Bytes = new TextEncoder().encode(utf8Text);
    const utf8BomBytes = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8Bytes]);

    expect(decodeCsvBytes(utf8Bytes)).toBe(utf8Text);
    expect(decodeCsvBytes(utf8BomBytes)).toBe(utf8Text);
    // 含字面量 U+FFFD 的合法 UTF-8 不被误判回退 GB18030
    const utf8WithReplacementChar = '客户名称*,结算币种*\n博远\uFFFD,CNY\n';
    expect(decodeCsvBytes(new TextEncoder().encode(utf8WithReplacementChar))).toBe(utf8WithReplacementChar);

    // "客户名称*,结算币种*\r\n博远,CNY\r\n" 的 GB18030/GBK 字节序列
    const gb18030Bytes = new Uint8Array([
      0xbf, 0xcd, 0xbb, 0xa7, 0xc3, 0xfb, 0xb3, 0xc6, 0x2a, 0x2c, // 客户名称*,
      0xbd, 0xe1, 0xcb, 0xe3, 0xb1, 0xd2, 0xd6, 0xd6, 0x2a, 0x0d, 0x0a, // 结算币种*\r\n
      0xb2, 0xa9, 0xd4, 0xb6, 0x2c, 0x43, 0x4e, 0x59, 0x0d, 0x0a, // 博远,CNY\r\n
    ]);
    expect(new TextDecoder('utf-8').decode(gb18030Bytes)).toContain('\uFFFD');
    expect(decodeCsvBytes(gb18030Bytes)).toBe('客户名称*,结算币种*\r\n博远,CNY\r\n');

    const file = new File([gb18030Bytes], 'customers-gbk.csv', { type: 'text/csv' });
    (file as any).arrayBuffer = async () => gb18030Bytes.buffer.slice(gb18030Bytes.byteOffset, gb18030Bytes.byteOffset + gb18030Bytes.byteLength);
    const parsed = await readImportFile('customer', file);
    expect(parsed.missing).toEqual([]);
    expect(parsed.rows).toEqual([{ name: '博远', currency: 'CNY', __row: '2' }]);
  });
  it('在不支持 gb18030/gbk 的运行环境下优雅降级而不抛错', () => {
    const OriginalTextDecoder = globalThis.TextDecoder;
    const gbBytes = new Uint8Array([0xbf, 0xcd, 0xbb, 0xa7]);
    const spy = vi.spyOn(globalThis, 'TextDecoder').mockImplementation(function (label?: string, options?: TextDecoderOptions) {
      if (label && label.toLowerCase() !== 'utf-8') {
        throw new RangeError('unsupported encoding');
      }
      return new OriginalTextDecoder('utf-8', options);
    } as any);
    try {
      expect(() => decodeCsvBytes(gbBytes)).not.toThrow();
    } finally {
      spy.mockRestore();
    }
  });

  it('多 Sheet 工作簿自动探测最佳工作表，并在抽屉内支持手动切换工作表重解析', async () => {
    const wb = XLSX.utils.book_new();
    const cover = XLSX.utils.aoa_to_sheet([['基础资料导入封面'], ['说明', '请查看第二张工作表']]);
    const sheet1 = XLSX.utils.aoa_to_sheet([
      ['客户名称*', '结算币种*'],
      ['示例客户甲', 'USD'],
    ]);
    const sheet2 = XLSX.utils.aoa_to_sheet([
      ['客户名称*', '结算币种*'],
      ['示例客户乙', 'EUR'],
      ['示例客户丙', 'CNY'],
    ]);
    XLSX.utils.book_append_sheet(wb, cover, '封面说明');
    XLSX.utils.book_append_sheet(wb, sheet1, '客户清单A');
    XLSX.utils.book_append_sheet(wb, sheet2, '客户清单B');
    const bytes = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);
    const file = new File([bytes as unknown as BlobPart], 'customers-multi.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    (file as any).arrayBuffer = async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

    // 1. 纯函数 readImportFile 自动定位最佳工作表
    const direct = await readImportFile('customer', file);
    expect(direct.sheetNames).toEqual(['封面说明', '客户清单A', '客户清单B']);
    expect(direct.activeSheet).toBe('客户清单A');
    expect(direct.missing).toEqual([]);
    expect(direct.rows).toEqual([{ name: '示例客户甲', currency: 'USD', __row: '2' }]);

    // 2. 抽屉 UI 自动定位并支持切换工作表立即重解析
    const host = document.createElement('div');
    document.body.append(host);
    const root: Root = createRoot(host);
    try {
      act(() => {
        root.render(
          <MistRoot>
            <ToastProvider>
              <BaseDataImportButton kind="customer" />
            </ToastProvider>
          </MistRoot>,
        );
      });
      await act(async () => {
        getByRole(host, 'button', { name: '批量导入' }).click();
      });
      const drawer = getByRole(document.body, 'dialog');
      const input = drawer.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      for (let i = 0; i < 6; i++) {
        await act(async () => {
          await new Promise(r => setTimeout(r, 0));
        });
      }

      expect(drawer.textContent).toContain('示例客户甲');
      const select = getByLabelText(drawer, '切换工作表') as HTMLSelectElement;
      expect(select.value).toBe('客户清单A');

      await act(async () => {
        select.value = '客户清单B';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(drawer.textContent).toContain('示例客户乙');
      expect(drawer.textContent).toContain('示例客户丙');
      expect(drawer.textContent).toContain('导入 2 行');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});

afterEach(() => {
  workspaceMock.run.mockReset();
  vi.restoreAllMocks();
});
