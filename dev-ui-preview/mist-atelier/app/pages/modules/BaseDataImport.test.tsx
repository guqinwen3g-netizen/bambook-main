// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getByLabelText, getByRole, queryByRole } from '@testing-library/dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { Nav } from '../../nav';
import { AssistantConversationProvider, stableAssistantStorageScope, useAssistantConversation } from '../../runtime/assistantConversation';

const workspaceMock = vi.hoisted(() => ({
  workspace: { id: 'ws-a' } as { id: string } | undefined,
  pending: null as any,
  run: vi.fn(),
  dismissError: vi.fn(),
}));
const sessionMock = vi.hoisted(() => ({
  enabled: false,
  canAiChat: true,
  sessionKey: 'base-import-sess',
  user: { id: 'u-base', displayName: '林晓' },
}));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => workspaceMock }));
vi.mock('../../runtime/auth', () => ({
  useOptionalMistSession: () =>
    sessionMock.enabled
      ? {
          status: 'authenticated',
          sessionKey: sessionMock.sessionKey,
          user: sessionMock.user,
          hasPermission: (scope: string) => (scope === 'ai:chat' ? sessionMock.canAiChat : true),
        }
      : null,
}));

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

  it('中国标准时区与 UTC 下 Excel 原生日期序列号精准转 YYYY-MM-DD（不提前 1 天），数值列不误转且消除浮点噪点', async () => {
    const makeXlsxFile = (ws: XLSX.WorkSheet, fileName: string) => {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
      const bytes = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);
      const file = new File([bytes as unknown as BlobPart], fileName, {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      (file as any).arrayBuffer = async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      return file;
    };

    // 1. 期初应收：原生 Excel 日期序列号 46249 -> 2026-08-15（绝非 2026-08-14），46309 -> 2026-10-14；
    //    同时票面金额恰好等于 46249（普通数值列绝不能误转成日期），未收余额含公式 IEEE-754 浮点噪点 59999.899999999994 -> 59999.9
    const arSheet: XLSX.WorkSheet = {
      '!ref': 'A1:G2',
      A1: { t: 's', v: '客户*' },
      B1: { t: 's', v: '原发票号*' },
      C1: { t: 's', v: '开票日期*' },
      D1: { t: 's', v: '到期日*' },
      E1: { t: 's', v: '币种*' },
      F1: { t: 's', v: '票面金额' },
      G1: { t: 's', v: '未收余额*' },
      A2: { t: 's', v: 'CUS-2026-0001' },
      B2: { t: 's', v: 'CI-2026-0815' },
      C2: { t: 'n', v: 46249, z: 'yyyy-mm-dd' },
      D2: { t: 'n', v: 46309, z: 'm/d/yy' },
      E2: { t: 's', v: 'USD' },
      F2: { t: 'n', v: 46249 },
      G2: { t: 'n', f: '100000-40000.1', v: 100000 - 40000.1 },
    };
    const arParsed = await readImportFile('openingReceivable', makeXlsxFile(arSheet, 'opening-ar.xlsx'));
    expect(arParsed.missing).toEqual([]);
    expect(arParsed.rows).toEqual([
      {
        customer: 'CUS-2026-0001',
        reference: 'CI-2026-0815',
        issuedAt: '2026-08-15',
        due: '2026-10-14',
        currency: 'USD',
        originalAmount: '46249',
        amount: '59999.9',
        __row: '2',
      },
    ]);

    // 2. 期初应付：原生日期 46270 -> 2026-09-05、46300 -> 2026-10-05；13 位数值发票号保留精确位；浮点噪点全部消噪
    const apSheet: XLSX.WorkSheet = {
      '!ref': 'A1:H2',
      A1: { t: 's', v: '供应商*' },
      B1: { t: 's', v: '供应商发票号*' },
      C1: { t: 's', v: '发票日期*' },
      D1: { t: 's', v: '到期日*' },
      E1: { t: 's', v: '币种*' },
      F1: { t: 's', v: '价税合计' },
      G1: { t: 's', v: '税额' },
      H1: { t: 's', v: '未付余额*' },
      A2: { t: 's', v: 'SUP-001' },
      B2: { t: 'n', v: 3301202600881 },
      C2: { t: 'n', v: 46270, z: 'yyyy/mm/dd' },
      D2: { t: 'n', v: 46300.75, z: 'yyyy-mm-dd hh:mm' },
      E2: { t: 's', v: 'CNY' },
      F2: { t: 'n', v: 59999.899999999994 },
      G2: { t: 'n', v: 19.999999999999996 },
      H2: { t: 'n', v: 46270 },
    };
    const apParsed = await readImportFile('openingPayable', makeXlsxFile(apSheet, 'opening-ap.xlsx'));
    expect(apParsed.missing).toEqual([]);
    expect(apParsed.rows).toEqual([
      {
        supplier: 'SUP-001',
        invoiceNo: '3301202600881',
        invoiceDate: '2026-09-05',
        due: '2026-10-05',
        currency: 'CNY',
        originalAmount: '59999.9',
        taxAmount: '20',
        amount: '46270',
        __row: '2',
      },
    ]);

    // 3. 客户档案：合作起始日（含原生序列号与 aoa_to_sheet Date 对象）精准转 YYYY-MM-DD，信用额度 46249 / 浮点不被误转
    const custSheet = XLSX.utils.aoa_to_sheet([
      ['客户名称*', '结算币种*', '合作起始日', '信用额度'],
      ['博远纺织', 'CNY', new Date(2026, 7, 15), 46249],
      ['Nordic', 'USD', '2026年8月15日', 0.1 + 0.2],
    ]);
    // 额外写入纯序列号日期行
    custSheet['A4'] = { t: 's', v: '海贸服装' };
    custSheet['B4'] = { t: 's', v: 'EUR' };
    custSheet['C4'] = { t: 'n', v: 46249, z: 'yyyy-mm-dd' };
    custSheet['D4'] = { t: 'n', v: 59999.899999999994 };
    custSheet['!ref'] = 'A1:D4';
    const custParsed = await readImportFile('customer', makeXlsxFile(custSheet, 'customers-date.xlsx'));
    expect(custParsed.rows).toEqual([
      { name: '博远纺织', currency: 'CNY', since: '2026-08-15', creditLimit: '46249', __row: '2' },
      { name: 'Nordic', currency: 'USD', since: '2026-08-15', creditLimit: '0.3', __row: '3' },
      { name: '海贸服装', currency: 'EUR', since: '2026-08-15', creditLimit: '59999.9', __row: '4' },
    ]);

    // 4. 产品档案（无日期列）：价格字段数字 46249 绝不被误转成日期，浮点消噪
    const prodParsed = parseImportTable('product', [
      ['公司产品编码*', '名称*', '类别*', '单位*', '成本价', '参考售价'],
      ['FB-001', '全棉府绸', '面料', '米', 46249, 18.500000000000004],
    ], 'products.xlsx');
    expect(prodParsed.rows).toEqual([
      { sku: 'FB-001', name: '全棉府绸', category: '面料', unit: '米', cost: '46249', refPrice: '18.5', __row: '2' },
    ]);

    // 5. 异常边界：非法日期文本保留原值供服务端逐行报错；NaN/Infinity 归空
    const badDateParsed = parseImportTable('openingReceivable', [
      ['客户*', '原发票号*', '开票日期*', '到期日*', '币种*', '未收余额*'],
      ['CUS-1', 'INV-BAD', '待定', 60, 'USD', Number.NaN],
    ], 'bad.xlsx');
    expect(badDateParsed.rows).toEqual([
      { customer: 'CUS-1', reference: 'INV-BAD', issuedAt: '待定', due: '1900-02-29', currency: 'USD', amount: '', __row: '2' },
    ]);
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
  workspaceMock.workspace = { id: 'ws-a' };
  workspaceMock.pending = null;
  workspaceMock.run.mockReset();
  workspaceMock.dismissError.mockReset();
  sessionMock.enabled = false;
  sessionMock.canAiChat = true;
  vi.restoreAllMocks();
});

describe('BaseDataImport 并发与工作区切换', () => {
  it('W82-Fix-B: 同步双击锁防重复导入、禁用按钮带 title 原因、切工作区重置抽屉与解析状态', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['客户名称*', '结算币种*'],
      ['示例客户', 'USD'],
    ]), '客户');
    const bytes = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);
    const file = new File([bytes as unknown as BlobPart], 'customers.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    (file as any).arrayBuffer = async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

    let finishRun!: (v: unknown) => void;
    workspaceMock.run.mockImplementation(() => new Promise(resolve => { finishRun = resolve; }));

    const host = document.createElement('div');
    document.body.append(host);
    const root: Root = createRoot(host);
    const renderBtn = () => act(() => {
      root.render(
        <MistRoot><ToastProvider><BaseDataImportButton kind="customer" /></ToastProvider></MistRoot>,
      );
    });
    try {
      renderBtn();
      await act(async () => { getByRole(host, 'button', { name: '批量导入' }).click(); });
      const drawer = getByRole(document.body, 'dialog');
      const importBtnBefore = getByRole(drawer, 'button', { name: '导入' }) as HTMLButtonElement;
      expect(importBtnBefore.disabled).toBe(true);
      expect(importBtnBefore.getAttribute('title')).toBe('请先选择文件');

      const input = drawer.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
      for (let i = 0; i < 6; i++) {
        await act(async () => { await new Promise(r => setTimeout(r, 0)); });
      }

      const importBtn = getByRole(drawer, 'button', { name: '导入 1 行' }) as HTMLButtonElement;
      await act(async () => { importBtn.click(); importBtn.click(); });
      expect(workspaceMock.run).toHaveBeenCalledTimes(1);

      // 切换工作区应立即重置抽屉与解析结果
      workspaceMock.workspace = { id: 'ws-b' };
      renderBtn();
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      await act(async () => { finishRun({ result: { imported: 1 } }); });

      await act(async () => { getByRole(host, 'button', { name: '批量导入' }).click(); });
      const reopened = getByRole(document.body, 'dialog');
      expect(reopened.textContent).not.toContain('示例客户');
      expect(getByRole(reopened, 'button', { name: '导入' })).toBeTruthy();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('W82-RT BLOCKER-2: isolates ws-a -> ws-b -> ws-a ABA so stale import cannot unlock new import', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['客户名称*', '结算币种*'],
      ['示例客户', 'USD'],
    ]), '客户');
    const bytes = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);
    const makeFile = () => {
      const f = new File([bytes as unknown as BlobPart], 'customers.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      (f as any).arrayBuffer = async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      return f;
    };

    let finishOld!: (v: unknown) => void;
    let finishNew!: (v: unknown) => void;
    workspaceMock.run
      .mockImplementationOnce(() => new Promise(r => { finishOld = r; }))
      .mockImplementationOnce(() => new Promise(r => { finishNew = r; }));

    const host = document.createElement('div');
    document.body.append(host);
    const root: Root = createRoot(host);
    const renderBtn = () => act(() => {
      root.render(<MistRoot><ToastProvider><BaseDataImportButton kind="customer" /></ToastProvider></MistRoot>);
    });
    const loadFile = async (drawer: HTMLElement) => {
      const input = drawer.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, 'files', { configurable: true, value: [makeFile()] });
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
      for (let i = 0; i < 6; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    };
    try {
      renderBtn();
      await act(async () => { getByRole(host, 'button', { name: '批量导入' }).click(); });
      let drawer = getByRole(document.body, 'dialog');
      await loadFile(drawer);
      await act(async () => { getByRole(drawer, 'button', { name: '导入 1 行' }).click(); });
      expect(workspaceMock.run).toHaveBeenCalledTimes(1);

      // A -> B -> A
      workspaceMock.workspace = { id: 'ws-b' };
      renderBtn();
      workspaceMock.workspace = { id: 'ws-a' };
      renderBtn();

      await act(async () => { getByRole(host, 'button', { name: '批量导入' }).click(); });
      drawer = getByRole(document.body, 'dialog');
      await loadFile(drawer);
      const newImportBtn = getByRole(drawer, 'button', { name: '导入 1 行' }) as HTMLButtonElement;
      await act(async () => { newImportBtn.click(); });
      expect(workspaceMock.run).toHaveBeenCalledTimes(2);

      // Stale A import resolves; must NOT unlock new A import or clear preview
      await act(async () => { finishOld({ result: { imported: 1 } }); });
      const activeBtn = getByRole(drawer, 'button', { name: '导入 1 行' }) as HTMLButtonElement;
      expect(activeBtn.disabled).toBe(true);
      await act(async () => { activeBtn.click(); });
      expect(workspaceMock.run).toHaveBeenCalledTimes(2);

      await act(async () => { finishNew({ result: { imported: 1 } }); });
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('W92-S8: ignores stale async file reads when a newer file is selected or workspace switches', async () => {
    workspaceMock.workspace = { id: 'ws-a' };
    const makeDeferredCsv = (name: string, text: string) => {
      let resolveBuf!: (buf: ArrayBuffer) => void;
      const file = new File([text], name, { type: 'text/csv' });
      const bytes = new TextEncoder().encode(text);
      (file as any).arrayBuffer = () => new Promise<ArrayBuffer>(resolve => {
        resolveBuf = () => resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      });
      return { file, resolve: () => resolveBuf(bytes.buffer as ArrayBuffer) };
    };
    const slow = makeDeferredCsv('slow.csv', '客户名称*,结算币种*\n旧客户,USD\n');
    const fast = makeDeferredCsv('fast.csv', '客户名称*,结算币种*\n新客户,EUR\n');
    const host = document.createElement('div');
    document.body.append(host);
    const root: Root = createRoot(host);
    const renderBtn = () => act(() => {
      root.render(<MistRoot><ToastProvider><BaseDataImportButton kind="customer" /></ToastProvider></MistRoot>);
    });
    try {
      renderBtn();
      await act(async () => { getByRole(host, 'button', { name: '批量导入' }).click(); });
      const drawer = getByRole(document.body, 'dialog');
      const input = drawer.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, 'files', { configurable: true, value: [slow.file] });
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
      Object.defineProperty(input, 'files', { configurable: true, value: [fast.file] });
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });

      await act(async () => { fast.resolve(); await new Promise(r => setTimeout(r, 0)); await new Promise(r => setTimeout(r, 0)); });
      expect(drawer.textContent).toContain('新客户');
      await act(async () => { slow.resolve(); await new Promise(r => setTimeout(r, 0)); await new Promise(r => setTimeout(r, 0)); });
      expect(drawer.textContent).toContain('新客户');
      expect(drawer.textContent).not.toContain('旧客户');

      const pendingWs = makeDeferredCsv('ws-old.csv', '客户名称*,结算币种*\n跨公司旧客户,CNY\n');
      Object.defineProperty(input, 'files', { configurable: true, value: [pendingWs.file] });
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
      workspaceMock.workspace = { id: 'ws-b' };
      renderBtn();
      await act(async () => { pendingWs.resolve(); await new Promise(r => setTimeout(r, 0)); });
      await act(async () => { getByRole(host, 'button', { name: '批量导入' }).click(); });
      expect(getByRole(document.body, 'dialog').textContent).not.toContain('跨公司旧客户');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('W128-Fix: 422 校验失败仅在抽屉内报错并清除全局提示，网络/待核对错误保留全局提示；重选修正版文件清错；xl 抽屉与 nowrap 预览表', async () => {
    const makeProductCsv = (name: string, text: string) => {
      const bytes = new TextEncoder().encode(text);
      const file = new File([bytes], name, { type: 'text/csv' });
      (file as any).arrayBuffer = async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      return file;
    };
    const badFile = makeProductCsv(
      'products-bad.csv',
      '公司产品编码*,名称*,类别*,单位*,成本价,参考售价\nSKU-01,全棉府绸,面料,米,20,30\nSKU-02,天丝斜纹,面料,米,-5,35\nSKU-03,亚麻平纹,面料,米,25,40\n',
    );
    const fixedFile = makeProductCsv(
      'products-fixed.csv',
      '公司产品编码*,名称*,类别*,单位*,成本价,参考售价\nSKU-01,全棉府绸,面料,米,20,30\nSKU-02,天丝斜纹,面料,米,22,35\nSKU-03,亚麻平纹,面料,米,25,40\n',
    );

    const validationMsg = '导入未执行，共 1 行不通过（行号按表格计，第 1 行为表头）：\n第 3 行：成本价须为非负数字';
    const validationErr = Object.assign(new Error(validationMsg), { status: 422 });
    const pendingErr = Object.assign(new Error('网络中断，结果待核对'), { mistPendingCommand: { requestId: 'req-1' } });
    const serverErr = Object.assign(new Error('服务暂不可用'), { status: 500 });

    const host = document.createElement('div');
    document.body.append(host);
    const root: Root = createRoot(host);
    const loadCsv = async (drawer: HTMLElement, file: File) => {
      const input = drawer.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
      for (let i = 0; i < 6; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    };
    try {
      act(() => {
        root.render(<MistRoot><ToastProvider><BaseDataImportButton kind="product" /></ToastProvider></MistRoot>);
      });
      await act(async () => { getByRole(host, 'button', { name: '批量导入' }).click(); });
      const drawer = getByRole(document.body, 'dialog');
      expect(drawer.getAttribute('data-size')).toBe('xl');

      await loadCsv(drawer, badFile);
      const previewTable = getByRole(drawer, 'table', { name: '导入预览' });
      expect(previewTable.style.minWidth).toBe('max-content');
      expect(previewTable.parentElement?.style.overflowX).toBe('auto');
      const headers = [...previewTable.querySelectorAll('thead th')] as HTMLTableCellElement[];
      expect(headers.length).toBeGreaterThanOrEqual(7);
      for (const th of headers) {
        expect(th.style.whiteSpace).toBe('nowrap');
      }
      const rowNumCell = previewTable.querySelector('tbody tr td') as HTMLTableCellElement;
      expect(rowNumCell.style.whiteSpace).toBe('nowrap');
      expect(drawer.textContent).toContain('共 3 行');
      const countSpan = [...drawer.querySelectorAll('span')].find(el => el.textContent === '共 3 行');
      expect(countSpan?.style.whiteSpace).toBe('nowrap');

      // 422 校验失败：抽屉内红框完整呈现，同时调用 dismissError 抑制全局「重新读取」提示
      workspaceMock.run.mockRejectedValueOnce(validationErr);
      await act(async () => { getByRole(drawer, 'button', { name: '导入 3 行' }).click(); });
      expect(drawer.textContent).toContain('导入未执行');
      expect(drawer.textContent).toContain('成本价须为非负数字');
      expect(workspaceMock.dismissError).toHaveBeenCalledTimes(1);
      expect(workspaceMock.dismissError).toHaveBeenCalledWith(validationMsg);

      // 重选修正版文件：清空抽屉错误并再次同步清除可能残留的对应全局错误
      workspaceMock.dismissError.mockClear();
      await loadCsv(drawer, fixedFile);
      expect(drawer.textContent).not.toContain('成本价须为非负数字');
      expect(workspaceMock.dismissError).toHaveBeenCalledTimes(1);
      expect(workspaceMock.dismissError).toHaveBeenCalledWith(validationMsg);

      // 真实网络/待核对错误（mistPendingCommand）保留全局提示，不调用 dismissError
      workspaceMock.dismissError.mockClear();
      workspaceMock.run.mockRejectedValueOnce(pendingErr);
      await act(async () => { getByRole(drawer, 'button', { name: '导入 3 行' }).click(); });
      expect(drawer.textContent).toContain('网络中断，结果待核对');
      expect(workspaceMock.dismissError).not.toHaveBeenCalled();

      // 5xx / status 0 / 408 / 429 / 无 status TypeError 均保留全局提示，不调用 dismissError
      for (const nonClientErr of [
        serverErr,
        new TypeError('Failed to fetch'),
        Object.assign(new Error('连接断开'), { status: 0 }),
        Object.assign(new Error('请求超时'), { status: 408 }),
        Object.assign(new Error('请求过于频繁'), { status: 429 }),
      ]) {
        workspaceMock.dismissError.mockClear();
        workspaceMock.run.mockRejectedValueOnce(nonClientErr);
        await act(async () => { getByRole(drawer, 'button', { name: '导入 3 行' }).click(); });
        expect(drawer.textContent).toContain(nonClientErr.message);
        expect(workspaceMock.dismissError).not.toHaveBeenCalled();
      }
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('W4-A: locates headers after preamble rows, supports English headers & 1904 dates, shows structured diagnostics, and hands off to Xiaozhu with ai:chat gate', async () => {
    // 1) Pure parsing: 3 preamble rows + English headers + 1904 date serial 44848 -> 2026-10-15
    const wb1904 = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ['Mock Apparel Buyer Directory'],
      ['Exported Date', '2026-10-15'],
      [],
      ['Customer Name', 'Currency', 'Start Date', 'Extra Memo'],
      ['Mock Apparel Co', 'USD', 44848, 'Note 1'],
    ]);
    wb1904.Workbook = { WBProps: { date1904: true } };
    XLSX.utils.book_append_sheet(wb1904, ws, 'Buyers');
    const bytes = new Uint8Array(XLSX.write(wb1904, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);
    const buyersFile = new File([bytes as unknown as BlobPart], 'buyers-1904.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    (buyersFile as any).arrayBuffer = async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

    const parsed = await readImportFile('customer', buyersFile);
    expect(parsed.detectedHeaderRow).toBe(4);
    expect(parsed.missing).toEqual([]);
    expect(parsed.ignored).toEqual(['Extra Memo']);
    expect(parsed.rows).toEqual([
      { name: 'Mock Apparel Co', currency: 'USD', since: '2026-10-15', __row: '5' },
    ]);

    // 2) UI structured diagnostics + one-click Xiaozhu handoff (gated by ai:chat)
    sessionMock.enabled = true;
    sessionMock.canAiChat = true;
    const go = vi.fn();
    const scope = `${sessionMock.sessionKey}:ws-a`;
    const storageScope = stableAssistantStorageScope(sessionMock.user.id, 'ws-a');
    let capturedConv!: ReturnType<typeof useAssistantConversation>;
    function ConvSpy() {
      capturedConv = useAssistantConversation(scope, storageScope);
      return null;
    }

    const host = document.createElement('div');
    document.body.append(host);
    const root: Root = createRoot(host);
    const renderDrawer = () =>
      act(() => {
        root.render(
          <MistRoot>
            <ToastProvider>
              <AssistantConversationProvider scope={scope} storageScope={storageScope}>
                <Nav.Provider value={{ route: { view: 'crm' }, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
                  <ConvSpy />
                  <BaseDataImportButton kind="customer" />
                </Nav.Provider>
              </AssistantConversationProvider>
            </ToastProvider>
          </MistRoot>,
        );
      });

    try {
      renderDrawer();
      await act(async () => { getByRole(host, 'button', { name: '批量导入' }).click(); });
      const drawer = getByRole(document.body, 'dialog');

      const badCsv = 'Mock Directory Title\nCustomer Name,UnknownCol\nMock Apparel Co,X\n';
      const badBytes = new TextEncoder().encode(badCsv);
      const badFile = new File([badBytes], 'missing-currency.csv', { type: 'text/csv' });
      (badFile as any).arrayBuffer = async () => badBytes.buffer.slice(badBytes.byteOffset, badBytes.byteOffset + badBytes.byteLength);

      const input = drawer.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, 'files', { configurable: true, value: [badFile] });
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
      for (let i = 0; i < 6; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)); });

      const diag = drawer.querySelector('[data-base-import-diagnostics]');
      expect(diag).toBeTruthy();
      expect(diag?.textContent).toContain('探测表头第 2 行');
      expect(diag?.textContent).toContain('Customer Name → 客户名称');
      expect(diag?.textContent).toContain('UnknownCol');
      expect(diag?.textContent).toContain('结算币种');

      await act(async () => { getByRole(drawer, 'button', { name: '交给小竹 AI 解析此表格' }).click(); });
      expect(capturedConv.files).toEqual([badFile]);
      expect(capturedConv.question).toContain('missing-currency.csv');
      expect(capturedConv.question).toContain('不要跳过确认直接写入');
      expect(go).toHaveBeenCalledWith('assistant', undefined, { section: 'drawer' });
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();

      // Without ai:chat, Xiaozhu handoff button is hidden
      sessionMock.canAiChat = false;
      renderDrawer();
      await act(async () => { getByRole(host, 'button', { name: '批量导入' }).click(); });
      const drawerNoAi = getByRole(document.body, 'dialog');
      const input2 = drawerNoAi.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input2, 'files', { configurable: true, value: [badFile] });
      await act(async () => { input2.dispatchEvent(new Event('change', { bubbles: true })); });
      for (let i = 0; i < 6; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)); });
      expect(queryByRole(drawerNoAi, 'button', { name: '交给小竹 AI 解析此表格' })).toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
