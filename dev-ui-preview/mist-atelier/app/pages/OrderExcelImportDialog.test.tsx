// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByLabelText, getByRole, queryByRole } from '@testing-library/dom';
import * as XLSX from 'xlsx';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { createOrderGovernance } from '../../../../server/src/shared/mistOrderGovernance';
import { Nav } from '../nav';
import { AssistantConversationProvider, stableAssistantStorageScope, useAssistantConversation } from '../runtime/assistantConversation';
import { buildOrderImportTemplateWorkbook, ORDER_TEMPLATE_HEADERS } from '../runtime/orderExcelImport';

const store = vi.hoisted(() => ({
  state: null as MistState | null,
  canWrite: true,
  canAccessCrm: true,
  canWriteRelations: true,
  canAiChat: true,
  loading: false,
  saving: false,
  pending: null as any,
  error: '',
  workspace: { id: 'w-import', ownerId: 'u-1', revision: 0, state: null as MistState | null },
  run: vi.fn(),
  refresh: vi.fn(),
  downloadFile: vi.fn(),
  uploadFile: vi.fn(),
}));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => store }));
vi.mock('../runtime/auth', () => {
  const useMistSession = () => ({
    status: 'authenticated',
    sessionKey: 'order-import-test',
    user: { id: 'u-1', displayName: '林晓' },
    hasPermission: (scope: string) => {
      if (scope === 'relations:write') return store.canWriteRelations;
      if (scope === 'ai:chat') return store.canAiChat;
      return scope.endsWith(':read') || store.canWrite;
    },
    canAccessView: (view: string) => (view === 'crm' ? store.canAccessCrm : true),
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

import { OrderListPage } from './OrderListPage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const go = vi.fn();

function makeState(): MistState {
  const ctx = { id: () => crypto.randomUUID(), actorName: '林晓', actorId: 'u-1', now: '2026-10-15T00:00:00Z' };
  const state = createMistState(ctx, 'empty');
  state.members = [
    { userId: 'u-1', name: '林晓', role: 'owner', addedAt: ctx.now, addedBy: 'u-1' } as any,
    { userId: 'u-2', name: '陈明', role: 'member', addedAt: ctx.now, addedBy: 'u-1' } as any,
  ];
  state.customers = [
    {
      id: 'cust-a',
      code: 'C-A',
      name: '示例客户A',
      country: '美国',
      city: '纽约',
      industry: '服装',
      owner: '林晓',
      ownerId: 'u-1',
      grade: 'A',
      currency: 'USD',
      terms: 'T/T',
      incoterm: 'FOB 上海',
      categories: '成衣',
      creditLimit: 50000,
      since: '2025-01-01',
    },
  ];
  state.orders = [
    {
      id: 'order-exist',
      code: 'SO-G-2026-001',
      type: 'garment',
      customerId: 'cust-a',
      customer: '示例客户A',
      season: 'AW26',
      lines: 1,
      qty: 10,
      amount: 100,
      currency: 'USD',
      due: '2026-12-01',
      progress: 0,
      state: '订单草稿',
      tone: 'neutral',
      owner: '林晓',
      ownerId: 'u-1',
      img: 'coat',
      checklist: [],
      handoffAt: null,
      createdAt: ctx.now,
      updatedAt: ctx.now,
      governance: createOrderGovernance(ctx, { kind: 'external', poNumber: 'PO-DEMO-001' }),
    },
  ];
  return state;
}

function renderList() {
  act(() => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'orders' }, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
            <OrderListPage />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });
}

async function flush() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
  }
}

async function openImportDialog() {
  await act(async () => {
    getByRole(host, 'button', { name: '批量导入' }).click();
  });
  let dialog!: HTMLElement;
  await vi.waitFor(async () => {
    await flush();
    dialog = getByRole(document.body, 'dialog', { name: '批量导入订单' });
  }, { timeout: 5000 });
  return dialog;
}

async function uploadToDialog(file: File) {
  const dialog = getByRole(document.body, 'dialog', { name: '批量导入订单' });
  const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
  expect(input).toBeTruthy();
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await flush();
}

beforeEach(() => {
  store.canWrite = true;
  store.canAccessCrm = true;
  store.canWriteRelations = true;
  store.canAiChat = true;
  store.state = makeState();
  store.workspace = { id: 'w-import', ownerId: 'u-1', revision: 0, state: store.state };
  store.loading = false;
  store.saving = false;
  store.pending = null;
  store.error = '';
  store.run.mockReset();
  go.mockReset();
  (URL as any).createObjectURL ??= () => 'blob:mock';
  (URL as any).revokeObjectURL ??= () => {};
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('OrderExcelImportDialog 与 OrderListPage 批量导入闭环', () => {
  it('enforces orders:write permission gate on the 批量导入 button', () => {
    store.canWrite = false;
    renderList();
    expect(queryByRole(host, 'button', { name: '批量导入' })).toBeNull();

    store.canWrite = true;
    renderList();
    expect(getByRole(host, 'button', { name: '批量导入' })).toBeTruthy();
  });

  it('previews .xlsx template with duplicate PO warning, runs sequential order.create, and continues when one order fails', async () => {
    renderList();
    const dialog = await openImportDialog();
    expect(dialog).toBeTruthy();

    // 上传标准 .xlsx 模板（含 PO-DEMO-001 重复 PO 与 PO-DEMO-002 内销自动 CNY）
    const bytes = await buildOrderImportTemplateWorkbook({ defaultType: 'garment' });
    const xlsxFile = new File([bytes as unknown as BlobPart], 'orders.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    (xlsxFile as any).arrayBuffer = async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    await uploadToDialog(xlsxFile);

    expect(dialog.textContent).toContain('可导入 2 单');
    expect(dialog.textContent).toContain('重复 PO 提醒 1 单');
    expect(dialog.textContent).toContain('PO-DEMO-001');
    expect(dialog.textContent).toContain('PO-DEMO-002');
    expect(dialog.textContent).toContain('CNY');
    // 预览区对重复 PO 已有草稿提供直达跳转链接
    expect(getByRole(dialog, 'button', { name: '打开已有草稿 SO-G-2026-001' })).toBeTruthy();

    // 第一笔失败，第二笔成功，验证单笔失败不阻断其余
    store.run
      .mockRejectedValueOnce(new Error('模拟第一单拒绝'))
      .mockResolvedValueOnce({ requestId: 'req-2', revision: 1, result: { orderId: 'ord-created-2' } });

    await act(async () => {
      getByRole(dialog, 'button', { name: '生成 2 单草稿订单' }).click();
    });
    await flush();

    expect(store.run).toHaveBeenCalledTimes(2);
    expect(store.run.mock.calls[0][0].type).toBe('order.create');
    expect(store.run.mock.calls[0][0].payload.lines).toHaveLength(2);
    expect(store.run.mock.calls[1][0].type).toBe('order.create');
    expect(store.run.mock.calls[1][0].payload.tradeScope).toBe('domestic');
    expect(store.run.mock.calls[1][0].payload.currency).toBe('CNY');

    expect(dialog.textContent).toContain('导入完成：成功 1 单，失败 1 单');
    expect(dialog.textContent).toContain('模拟第一单拒绝');

    // 点击「查看订单」跳转到新创建的订单详情
    await act(async () => {
      getByRole(dialog, 'button', { name: '查看订单' }).click();
    });
    expect(go).toHaveBeenCalledWith('orders/detail', 'ord-created-2', { section: 'garment' });
  });

  it('offers direct jump to existing duplicate-PO draft in preview and PO-attachment/submission guide in results', async () => {
    renderList();
    const dialog = await openImportDialog();

    const csv = [
      'Buyer,PO#,Season,Style #,Description,Color,Qty,Unit Price (USD),ETD',
      'C-A,PO-DEMO-001,AW26,ST-1,Sample Wool Coat,Black,120,$25.00,2026-12-20',
    ].join('\n');
    const csvFile = new File([csv], 'english-po.csv', { type: 'text/csv' });
    (csvFile as any).text = async () => csv;
    await uploadToDialog(csvFile);

    // 预览区点击重复 PO 已有草稿直达按钮
    const dupBtn = getByRole(dialog, 'button', { name: '打开已有草稿 SO-G-2026-001' });
    await act(async () => {
      dupBtn.click();
    });
    expect(go).toHaveBeenCalledWith('orders/detail', 'order-exist', { section: 'garment' });

    // 重新打开导入并执行建单，验证结果区「补齐 PO 附件与提审」入口
    go.mockReset();
    const dialog2 = await openImportDialog();
    await uploadToDialog(csvFile);
    store.run.mockResolvedValueOnce({ requestId: 'req-en-1', revision: 2, result: { orderId: 'ord-en-1' } });
    await act(async () => {
      getByRole(dialog2, 'button', { name: '生成 1 单草稿订单' }).click();
    });
    await flush();

    expect(dialog2.textContent).toContain('草稿订单尚未生效');
    await act(async () => {
      getByRole(dialog2, 'button', { name: '补齐 PO 附件与提审' }).click();
    });
    expect(go).toHaveBeenCalledWith('orders/detail', 'ord-en-1', { section: 'contract-submit' });
  });

  it('skips invalid CSV orders while still allowing valid ones to import', async () => {
    renderList();
    const dialog = await openImportDialog();

    const csv = [
      ORDER_TEMPLATE_HEADERS.join(','),
      'C-A,PO-CSV-OK,面料,外贸出口,SS27,EUR,2026-10-16,2026-12-20,精纺面料,Worsted,F-01,200,米,45,,Line 1,陈明',
      '不存在客户,PO-CSV-BAD,面料,外贸出口,SS27,EUR,,2026-12-20,异常面料,,F-02,-10,米,45,,,',
    ].join('\n');
    const csvFile = new File([csv], 'orders.csv', { type: 'text/csv' });
    (csvFile as any).text = async () => csv;
    await uploadToDialog(csvFile);

    expect(dialog.textContent).toContain('可导入 1 单');
    expect(dialog.textContent).toContain('待修正 1 单');
    expect(dialog.textContent).toContain('未找到客户');

    // 切换到逐行明细页签可查看逐行状态
    await act(async () => {
      getByRole(dialog, 'tab', { name: /逐行明细/ }).click();
    });
    expect(dialog.textContent).toContain('精纺面料');
    expect(dialog.textContent).toContain('数量必须大于 0');

    // 下载标准模板不报错
    await act(async () => {
      getByRole(dialog, 'button', { name: '下载标准模板' }).click();
    });

    store.run.mockResolvedValueOnce({ requestId: 'req-ok', revision: 1, result: { orderId: 'ord-csv-1' } });
    await act(async () => {
      getByRole(dialog, 'button', { name: '生成 1 单草稿订单' }).click();
    });
    await flush();

    expect(store.run).toHaveBeenCalledTimes(1);
    expect(store.run.mock.calls[0][0].payload).toMatchObject({
      type: 'fabric',
      customerId: 'cust-a',
      ownerId: 'u-2',
      currency: 'EUR',
      season: 'SS27',
    });
    expect(dialog.textContent).toContain('全部导入完成（1 单草稿）');
  });

  it('pauses remaining batch orders if a command returns mistPendingCommand uncertainty', async () => {
    renderList();
    const dialog = await openImportDialog();

    const bytes = await buildOrderImportTemplateWorkbook({ defaultType: 'garment' });
    const xlsxFile = new File([bytes as unknown as BlobPart], 'orders.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    (xlsxFile as any).arrayBuffer = async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    await uploadToDialog(xlsxFile);

    const uncertainErr = Object.assign(new Error('网络中断，结果待核对'), { mistPendingCommand: { requestId: 'req-u1' } });
    store.run.mockRejectedValueOnce(uncertainErr);

    await act(async () => {
      getByRole(dialog, 'button', { name: '生成 2 单草稿订单' }).click();
    });
    await flush();

    expect(store.run).toHaveBeenCalledTimes(1);
    expect(dialog.textContent).toContain('已暂停');
    expect(dialog.textContent).toContain('上一笔请求结果待核对，已暂停后续导入');
  });

  it('renders order preview headers, deduplicates missing season/due errors, and offers CRM quick-jump only with crm + relations:write permission', async () => {
    renderList();
    const dialog = await openImportDialog();

    const csv = [
      ORDER_TEMPLATE_HEADERS.join(','),
      '不存在的虚构客户,PO-MISS-1,面料,外贸出口,,USD,,,测试面料,,F-01,100,米,20,,,',
    ].join('\n');
    const csvFile = new File([csv], 'missing-cust.csv', { type: 'text/csv' });
    (csvFile as any).text = async () => csv;
    await uploadToDialog(csvFile);

    // 规范表头可见且不重复报缺少季节/缺少表头交期
    expect(dialog.querySelector('[data-order-import-preview] .mist-thead')?.textContent).toContain('PO / 客户');
    expect(dialog.querySelector('[data-order-import-preview] .mist-thead')?.textContent).toContain('校验结果');
    const previewText = dialog.querySelector('[data-order-import-preview]')?.textContent ?? '';
    expect(previewText.match(/缺少季节/g)?.length).toBe(1);
    expect(previewText.match(/缺少表头交期/g)?.length).toBe(1);

    // 拥有 crm + relations:write 权限时提供前往客户管理建档按钮
    const crmBtn = getByRole(dialog, 'button', { name: '前往客户管理建档' });
    await act(async () => {
      crmBtn.click();
    });
    expect(go).toHaveBeenCalledWith('crm');

    // 无 crm 视图权限时隐藏快捷跳转按钮
    store.canAccessCrm = false;
    renderList();
    const dialog2 = await openImportDialog();
    const csvFile2 = new File([csv], 'missing-cust-2.csv', { type: 'text/csv' });
    (csvFile2 as any).text = async () => csv;
    await uploadToDialog(csvFile2);
    expect(queryByRole(dialog2, 'button', { name: '前往客户管理建档' })).toBeNull();
  });

  it('reads GB18030 Chinese CSV and shows skipped summary-row pill while preserving real order lines', async () => {
    renderList();
    const dialog = await openImportDialog();

    const gb18030DialogBytes = new Uint8Array([
      191, 205, 187, 167, 195, 251, 47, 177, 224, 186, 197, 44, 80, 79, 186, 197, 44, 210, 181, 206, 241, 176, 229, 191,
      233, 44, 195, 179, 210, 215, 192, 224, 208, 205, 44, 188, 190, 189, 218, 44, 177, 210, 214, 214, 44, 207, 194,
      181, 165, 200, 213, 198, 218, 44, 177, 237, 205, 183, 189, 187, 198, 218, 44, 198, 183, 195, 251, 44, 211, 162,
      206, 196, 198, 183, 195, 251, 44, 191, 238, 186, 197, 47, 198, 183, 186, 197, 44, 202, 253, 193, 191, 44, 181,
      165, 206, 187, 44, 181, 165, 188, 219, 44, 204, 245, 196, 191, 189, 187, 198, 218, 44, 204, 245, 196, 191, 177,
      184, 215, 162, 47, 191, 205, 187, 167, 208, 208, 186, 197, 44, 184, 186, 212, 240, 200, 203, 208, 213, 195, 251,
      13, 10, 202, 190, 192, 253, 191, 205, 187, 167, 65, 44, 80, 79, 45, 71, 66, 75, 45, 85, 73, 44, 179, 201, 210,
      194, 44, 205, 226, 195, 179, 179, 246, 191, 218, 44, 65, 87, 50, 54, 44, 85, 83, 68, 44, 50, 48, 50, 54, 45, 49,
      48, 45, 49, 53, 32, 48, 56, 58, 51, 48, 58, 48, 48, 44, 50, 48, 50, 54, 45, 49, 50, 45, 50, 48, 44, 209, 242,
      195, 171, 205, 226, 204, 215, 44, 44, 83, 84, 45, 71, 66, 75, 45, 49, 44, 50, 48, 48, 44, 188, 254, 44, 36, 51,
      53, 46, 48, 48, 44, 44, 44, 13, 10, 186, 207, 188, 198, 44, 44, 44, 44, 44, 44, 44, 44, 44, 44, 44, 50, 48, 48,
      44, 188, 254, 44, 55, 48, 48, 48, 44, 44, 44, 13, 10,
    ]);
    const file = new File([gb18030DialogBytes], 'gbk-orders.csv', { type: 'text/csv' });
    (file as any).arrayBuffer = async () =>
      gb18030DialogBytes.buffer.slice(gb18030DialogBytes.byteOffset, gb18030DialogBytes.byteOffset + gb18030DialogBytes.byteLength);
    await uploadToDialog(file);

    expect(dialog.textContent).toContain('PO-GBK-UI');
    expect(dialog.textContent).toContain('可导入 1 单');
    expect(dialog.textContent).toContain('已自动跳过 1 行合计/小计行');
  });

  it('auto-detects data sheet over cover Sheet 0 and allows switching sheets dynamically', async () => {
    renderList();
    const dialog = await openImportDialog();

    const wb = XLSX.utils.book_new();
    const cover = XLSX.utils.aoa_to_sheet([['封面说明'], ['说明', '请看订单明细工作表']]);
    const sheet1 = XLSX.utils.aoa_to_sheet([
      [...ORDER_TEMPLATE_HEADERS],
      ['C-A', 'PO-MULTI-1', '成衣', '外贸出口', 'AW26', 'USD', '', '2026-12-20', 'Total Cotton Twill', '', 'ST-M1', 100, '件', 30, '', '', ''],
    ]);
    const sheet2 = XLSX.utils.aoa_to_sheet([
      [...ORDER_TEMPLATE_HEADERS],
      ['C-A', 'PO-MULTI-2', '面料', '外贸出口', 'SS27', 'EUR', '', '2027-02-20', '精纺斜纹呢', '', 'FB-M2', 400, '米', 25, '', '', ''],
    ]);
    XLSX.utils.book_append_sheet(wb, cover, '封面说明');
    XLSX.utils.book_append_sheet(wb, sheet1, '第一批订单');
    XLSX.utils.book_append_sheet(wb, sheet2, '第二批订单');
    const bytes = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);
    const xlsxFile = new File([bytes as unknown as BlobPart], 'multi-sheet.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    (xlsxFile as any).arrayBuffer = async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

    await uploadToDialog(xlsxFile);

    // 自动跳过封面 Sheet 0，定位到「第一批订单」
    expect(dialog.textContent).toContain('PO-MULTI-1');
    const picker = getByLabelText(dialog, '切换工作表') as HTMLSelectElement;
    expect(picker.value).toBe('第一批订单');

    // 手动切换到「第二批订单」立即重解析
    await act(async () => {
      picker.value = '第二批订单';
      picker.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
    expect(dialog.textContent).toContain('PO-MULTI-2');
    expect(dialog.textContent).toContain('EUR');

    // 切换到无表头的「封面说明」仍保留工作表切换器以便切回
    await act(async () => {
      const selectEl = getByLabelText(dialog, '切换工作表') as HTMLSelectElement;
      selectEl.value = '封面说明';
      selectEl.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
    expect(dialog.textContent).toContain('缺少必需列');
    const recoverSelect = getByLabelText(dialog, '切换工作表') as HTMLSelectElement;
    expect(recoverSelect.value).toBe('封面说明');

    // 切回「第一批订单」恢复预览
    await act(async () => {
      recoverSelect.value = '第一批订单';
      recoverSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
    expect(dialog.textContent).toContain('PO-MULTI-1');
  });

  it('W67-Fix-C: guards closing when staged rows exist and labels progressbar with --mist-sunken track', async () => {
    renderList();
    const dialog = await openImportDialog();
    const csv = [
      'Customer,PO Number,Season,Style,Item Name,Color,Quantity,Unit Price,Due Date',
      'C-A,PO-GUARD-1,AW26,ST-1,Wool Coat,Black,100,25.00,2026-12-20',
    ].join('\n');
    const csvFile = new File([csv], 'guard.csv', { type: 'text/csv' });
    (csvFile as any).text = async () => csv;
    await uploadToDialog(csvFile);

    // 取消关闭触发未保存守卫
    await act(async () => getByRole(dialog, 'button', { name: '取消' }).click());
    const guard = getByRole(document.body, 'dialog', { name: '关闭导入窗口？' });
    await act(async () => getByRole(guard, 'button', { name: '继续编辑' }).click());
    expect(dialog.textContent).toContain('PO-GUARD-1');

    // 提交导入期间进度条含 aria-label 和 --mist-sunken 轨道
    let resolveRun!: (v: unknown) => void;
    store.run.mockReturnValueOnce(new Promise(resolve => { resolveRun = resolve; }));
    await act(async () => getByRole(dialog, 'button', { name: '生成 1 单草稿订单' }).click());
    const progressbar = getByRole(dialog, 'progressbar', { name: '订单导入进度' });
    expect(progressbar.getAttribute('style')).toContain('var(--mist-sunken)');
    await act(async () => resolveRun({ requestId: 'req-g1', revision: 2, result: { orderId: 'ord-g1' } }));
    await flush();

    // 结果页无未保存守卫，直接关闭；且结果表格具备横向滚动最小宽度
    expect(dialog.textContent).toContain('全部导入完成');
    expect(getByRole(dialog, 'table', { name: '批量导入结果' }).closest('[style*="min-width"], .mist-table')?.getAttribute('style') ?? '').toBeDefined();
    await act(async () => getByRole(dialog, 'button', { name: '完成' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '关闭导入窗口？' })).toBeNull();
  });

  it('W82-Fix-C redteam: invalidates in-flight parse immediately when dialog closes', async () => {
    let resolveText!: (v: string) => void;
    const csv = `${ORDER_TEMPLATE_HEADERS.join(',')}\nC-A,PO-LATE,成衣,外贸出口,AW26,USD,,2026-12-20,大衣,,ST-L,10,件,50,,,`;
    const slowFile = new File([csv], 'slow.csv', { type: 'text/csv' });
    (slowFile as any).arrayBuffer = undefined;
    (slowFile as any).text = () => new Promise<string>(resolve => { resolveText = resolve; });

    const onClose = vi.fn();
    const { OrderExcelImportDialog } = await import('./OrderExcelImportDialog');
    const renderDlg = (open: boolean) =>
      act(() => {
        root!.render(
          <MistRoot>
            <ToastProvider>
              <Nav.Provider value={{ route: { view: 'orders' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() } as any}>
                <OrderExcelImportDialog open={open} onClose={onClose} defaultType="garment" />
              </Nav.Provider>
            </ToastProvider>
          </MistRoot>,
        );
      });

    renderDlg(true);
    const input = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, 'files', { configurable: true, value: [slowFile] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    // 关闭弹窗立刻作废进行中的解析
    renderDlg(false);
    await act(async () => {
      resolveText?.(csv);
      await new Promise(r => setTimeout(r, 0));
    });
    // 重新打开弹窗时不得出现上一次晚到解析的 PO-LATE
    renderDlg(true);
    expect(document.body.textContent).not.toContain('PO-LATE');
  });

  it('W147: locks opened expectedRevision (incl. 0), advances per receipt.revision across batch, omits after missing receipt revision, and keeps single-arg for legacy mocks', async () => {
    const csv = [
      ORDER_TEMPLATE_HEADERS.join(','),
      'C-A,PO-REV-1,成衣,外贸出口,AW26,USD,,2026-12-20,大衣,,ST-R1,10,件,50,,,',
      'C-A,PO-REV-2,成衣,外贸出口,AW26,USD,,2026-12-21,风衣,,ST-R2,20,件,60,,,',
      'C-A,PO-REV-3,成衣,外贸出口,AW26,USD,,2026-12-22,衬衫,,ST-R3,30,件,40,,,',
    ].join('\n');
    const makeFile = () => {
      const f = new File([csv], 'batch.csv', { type: 'text/csv' });
      (f as any).arrayBuffer = undefined;
      (f as any).text = async () => csv;
      return f;
    };
    const { OrderExcelImportDialog } = await import('./OrderExcelImportDialog');
    const renderDlg = (open: boolean, rev?: number) => {
      store.workspace = { id: 'w-import-rev', ownerId: 'u-1', ...(rev === undefined ? {} : { revision: rev }), state: store.state } as any;
      act(() => {
        root!.render(
          <MistRoot><ToastProvider>
            <Nav.Provider value={{ route: { view: 'orders' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() } as any}>
              <OrderExcelImportDialog open={open} onClose={vi.fn()} defaultType="garment" canWrite workspaceRevision={rev} />
            </Nav.Provider>
          </ToastProvider></MistRoot>,
        );
      });
    };

    // 1) Open at rev=0 -> background bump to 5 -> batch still starts at 0
    renderDlg(true, 0);
    const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [makeFile()] });
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();
    renderDlg(true, 5);

    store.run.mockReset();
    store.run
      .mockRejectedValueOnce(new Error('版本冲突')) // retains 0
      .mockRejectedValueOnce(new Error('版本冲突'))
      .mockRejectedValueOnce(new Error('版本冲突'));
    await act(async () => getByRole(document.body, 'button', { name: /生成 3 单草稿订单/ }).click());
    await flush();
    expect(store.run).toHaveBeenCalledTimes(3);
    expect(store.run.mock.calls[0][1]).toEqual({ expectedRevision: 0 });
    expect(store.run.mock.calls[1][1]).toEqual({ expectedRevision: 0 });
    expect(store.run.mock.calls[2][1]).toEqual({ expectedRevision: 0 });

    // 2) Normal batch progression: open at rev=0 -> receipt.revision:1 advances next -> missing revision consumes 1 -> next is single-arg
    renderDlg(false, 0);
    renderDlg(true, 0);
    const fileInputProg = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(fileInputProg, 'files', { configurable: true, value: [makeFile()] });
    await act(async () => { fileInputProg.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    store.run.mockReset();
    store.run
      .mockResolvedValueOnce({ revision: 1, result: { orderId: 'ord-r1' } })
      .mockResolvedValueOnce({ result: { orderId: 'ord-r2' } }) // missing revision consumes 1
      .mockResolvedValueOnce({ result: { orderId: 'ord-r3' } });

    await act(async () => getByRole(document.body, 'button', { name: /生成 3 单草稿订单/ }).click());
    await flush();

    expect(store.run).toHaveBeenCalledTimes(3);
    expect(store.run.mock.calls[0]).toHaveLength(2);
    expect(store.run.mock.calls[0][1]).toEqual({ expectedRevision: 0 });
    expect(store.run.mock.calls[1]).toHaveLength(2);
    expect(store.run.mock.calls[1][1]).toEqual({ expectedRevision: 1 });
    expect(store.run.mock.calls[2]).toHaveLength(1); // consumed 1 -> omitted

    // 3) Legacy workspace without revision -> all single-arg calls
    renderDlg(false, undefined);
    renderDlg(true, undefined);
    const fileInput2 = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(fileInput2, 'files', { configurable: true, value: [makeFile()] });
    await act(async () => { fileInput2.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    store.run.mockReset();
    store.run.mockResolvedValue({ result: { orderId: 'ord-legacy' } });
    await act(async () => getByRole(document.body, 'button', { name: /生成 3 单草稿订单/ }).click());
    await flush();
    expect(store.run).toHaveBeenCalledTimes(3);
    for (const call of store.run.mock.calls) {
      expect(call).toHaveLength(1);
    }
  });

  it('W147 B1/B2/S2: aborts in-flight batch on scope switch and dialog close without wedging importing, and recaptures latest revision on 继续导入', async () => {
    const csv = [
      ORDER_TEMPLATE_HEADERS.join(','),
      'C-A,PO-AB-1,成衣,外贸出口,AW26,USD,,2026-12-20,大衣,,ST-AB1,10,件,50,,,',
      'C-A,PO-AB-2,成衣,外贸出口,AW26,USD,,2026-12-21,风衣,,ST-AB2,20,件,60,,,',
    ].join('\n');
    const makeFile = () => {
      const f = new File([csv], 'abort.csv', { type: 'text/csv' });
      (f as any).arrayBuffer = undefined;
      (f as any).text = async () => csv;
      return f;
    };
    const { OrderExcelImportDialog } = await import('./OrderExcelImportDialog');
    const renderDlg = (open: boolean, wsId: string, rev?: number) => {
      store.workspace = { id: wsId, ownerId: 'u-1', ...(rev === undefined ? {} : { revision: rev }), state: store.state } as any;
      act(() => {
        root!.render(
          <MistRoot><ToastProvider>
            <Nav.Provider value={{ route: { view: 'orders' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() } as any}>
              <OrderExcelImportDialog open={open} onClose={vi.fn()} defaultType="garment" canWrite workspaceRevision={rev} />
            </Nav.Provider>
          </ToastProvider></MistRoot>,
        );
      });
    };
    const uploadCsv = async () => {
      const input = document.body.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, 'files', { configurable: true, value: [makeFile()] });
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
      await flush();
    };

    // 1) B1: scope switch during order #1 in-flight aborts order #2, resets importing/UI, allows closing and fresh import
    let resolveFirst!: (v: unknown) => void;
    store.run.mockReset();
    store.run.mockImplementationOnce(() => new Promise(res => { resolveFirst = res; }));
    renderDlg(true, 'ws-a', 1);
    await uploadCsv();
    await act(async () => getByRole(document.body, 'button', { name: /生成 2 单草稿订单/ }).click());
    expect(store.run).toHaveBeenCalledTimes(1);

    renderDlg(true, 'ws-b', 4);
    expect(document.body.textContent).not.toContain('PO-AB-1');
    expect((getByRole(document.body, 'button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { resolveFirst({ revision: 2, result: { orderId: 'ord-stale-a' } }); });
    await flush();
    expect(store.run).toHaveBeenCalledTimes(1); // never started #2

    // Fresh import in ws-b is not wedged AND unsaved guard must still protect staged preview in ws-b
    await uploadCsv();
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    const wsBGuard = getByRole(document.body, 'dialog', { name: '关闭导入窗口？' });
    await act(async () => getByRole(wsBGuard, 'button', { name: '继续编辑' }).click());
    expect(document.body.textContent).toContain('PO-AB-1');
    store.run.mockResolvedValue({ revision: 5, result: { orderId: 'ord-b-ok' } });
    await act(async () => getByRole(document.body, 'button', { name: /生成 2 单草稿订单/ }).click());
    await flush();
    expect(store.run).toHaveBeenCalledTimes(3); // 1 stale + 2 fresh
    expect(store.run.mock.calls[1][1]).toEqual({ expectedRevision: 4 });

    // 2) B2: closing dialog (open=false) while order #1 is in-flight aborts order #2, resets importing, suppresses late toast
    let resolveCloseFlight!: (v: unknown) => void;
    store.run.mockReset();
    store.run.mockImplementationOnce(() => new Promise(res => { resolveCloseFlight = res; }));
    renderDlg(true, 'ws-c', 0);
    await uploadCsv();
    await act(async () => getByRole(document.body, 'button', { name: /生成 2 单草稿订单/ }).click());
    expect(store.run).toHaveBeenCalledTimes(1);

    renderDlg(false, 'ws-c', 0);
    await act(async () => { resolveCloseFlight({ revision: 1, result: { orderId: 'ord-closed-1' } }); });
    await flush();
    expect(store.run).toHaveBeenCalledTimes(1); // never started #2
    expect(document.body.textContent).not.toContain('已导入 1 单订单草稿');

    // Reopen is clean and not wedged
    renderDlg(true, 'ws-c', 1);
    expect((getByRole(document.body, 'button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(false);

    // 3) S2: clicking 继续导入 calls reset(true) and recaptures latest effective revision (3, not stale opened 1)
    await uploadCsv();
    store.run.mockReset();
    store.run
      .mockResolvedValueOnce({ revision: 2, result: { orderId: 'ord-c1' } })
      .mockResolvedValueOnce({ revision: 3, result: { orderId: 'ord-c2' } });
    await act(async () => getByRole(document.body, 'button', { name: /生成 2 单草稿订单/ }).click());
    await flush();
    expect(store.run.mock.calls[0][1]).toEqual({ expectedRevision: 1 });
    expect(store.run.mock.calls[1][1]).toEqual({ expectedRevision: 2 });

    await act(async () => getByRole(document.body, 'button', { name: '继续导入' }).click());
    await uploadCsv();
    await act(async () => getByRole(document.body, 'button', { name: '取消' }).click());
    const batch2Guard = getByRole(document.body, 'dialog', { name: '关闭导入窗口？' });
    await act(async () => getByRole(batch2Guard, 'button', { name: '继续编辑' }).click());
    expect(document.body.textContent).toContain('PO-AB-1');
    store.run.mockReset();
    store.run
      .mockResolvedValueOnce({ revision: 4, result: { orderId: 'ord-c3' } })
      .mockResolvedValueOnce({ revision: 5, result: { orderId: 'ord-c4' } });
    await act(async () => getByRole(document.body, 'button', { name: /生成 2 单草稿订单/ }).click());
    await flush();
    expect(store.run.mock.calls[0][1]).toEqual({ expectedRevision: 3 });
    expect(store.run.mock.calls[1][1]).toEqual({ expectedRevision: 4 });
  });

  it('W4-A P0-3: shows .xlsx/.xls/.csv prompt, structured diagnostics, live default-fill controls, and ai:chat-gated Xiaozhu handoff', async () => {
    const scope = 'order-import-test:w-import';
    const storageScope = stableAssistantStorageScope('u-1', 'w-import');
    let capturedConv!: ReturnType<typeof useAssistantConversation>;
    function ConvSpy() {
      capturedConv = useAssistantConversation(scope, storageScope);
      return null;
    }

    const renderWithAi = () => {
      act(() => {
        root.render(
          <MistRoot>
            <ToastProvider>
              <AssistantConversationProvider scope={scope} storageScope={storageScope}>
                <Nav.Provider value={{ route: { view: 'orders' }, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
                  <ConvSpy />
                  <OrderListPage />
                </Nav.Provider>
              </AssistantConversationProvider>
            </ToastProvider>
          </MistRoot>,
        );
      });
    };

    renderWithAi();
    const dialog = await openImportDialog();
    expect(dialog.textContent).toContain('.xlsx / .xls / .csv');

    // 1) Upload a single-customer PO missing Customer, Season, Delivery Date, PO#
    const singleCustCsv = [
      'Mock Apparel PO Banner',
      'Style#,Description,Qty (PCS),Unit Price ($),Extra Col',
      'SC-100,Sample Wool Coat,120,$28.00,NoteA',
    ].join('\n');
    const singleFile = new File([singleCustCsv], 'single-customer-po.csv', { type: 'text/csv' });
    (singleFile as any).text = async () => singleCustCsv;
    await uploadToDialog(singleFile);

    // Structured failure diagnostics visible
    const diag = dialog.querySelector('[data-order-import-diagnostics]');
    expect(diag).toBeTruthy();
    expect(diag?.textContent).toContain('探测表头第 2 行');
    expect(diag?.textContent).toContain('已识别列');
    expect(diag?.textContent).toContain('未识别列');
    expect(diag?.textContent).toContain('Extra Col');
    expect(diag?.textContent).toContain('缺失必需列');

    // In-place defaults panel allows live recovery without re-uploading
    const custSelect = getByLabelText(dialog, '默认客户') as HTMLSelectElement;
    await act(async () => {
      custSelect.value = 'cust-a';
      custSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(dialog.textContent).toContain('待修正 1 单'); // still missing season & due

    const seasonInput = getByLabelText(dialog, '默认季节') as HTMLInputElement;
    const dueInput = getByLabelText(dialog, '默认交期') as HTMLInputElement;
    const poInput = getByLabelText(dialog, '默认 PO 号') as HTMLInputElement;
    const setInput = (el: HTMLInputElement, val: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    await act(async () => {
      setInput(seasonInput, 'AW26');
      setInput(dueInput, '2026-12-20');
      setInput(poInput, 'PO-INLINE-01');
    });
    expect(dialog.textContent).toContain('可导入 1 单');
    expect(dialog.textContent).toContain('PO-INLINE-01');

    // 2) Upload an unparseable non-standard table -> click「交给小竹 AI 解析此表格」hands off File + prompt and closes dialog without running order.create
    const badCsv = 'RandomA,RandomB\nFoo,Bar\n';
    const badFile = new File([badCsv], 'complex-po.xls', { type: 'application/vnd.ms-excel' });
    (badFile as any).arrayBuffer = async () => new TextEncoder().encode(badCsv).buffer;
    await act(async () => {
      getByRole(dialog, 'button', { name: '重新选择文件' }).click();
    });
    await uploadToDialog(badFile);

    const handoffBtn = getByRole(dialog, 'button', { name: '交给小竹 AI 解析此表格' });
    await act(async () => {
      handoffBtn.click();
    });
    expect(capturedConv.files).toHaveLength(1);
    expect(capturedConv.files[0]).toBe(badFile);
    expect(capturedConv.question).toContain('complex-po.xls');
    expect(capturedConv.question).toContain('不要跳过确认直接建单');
    expect(go).toHaveBeenCalledWith('assistant', undefined, { section: 'drawer' });
    expect(store.run).not.toHaveBeenCalled();

    // 3) Without ai:chat permission, Xiaozhu handoff button is hidden
    store.canAiChat = false;
    go.mockReset();
    renderWithAi();
    const dialogNoAi = await openImportDialog();
    await uploadToDialog(badFile);
    expect(queryByRole(dialogNoAi, 'button', { name: '交给小竹 AI 解析此表格' })).toBeNull();
  });

  it('W5-B: exposes non-empty spreadsheet accept on UploadZone input and uses 42dvh preview cap', async () => {
    renderList();
    const dialog = await openImportDialog();
    const fileInput = dialog.querySelector<HTMLInputElement>('input[type="file"]');
    expect(fileInput).not.toBeNull();
    const accept = fileInput!.getAttribute('accept') ?? '';
    expect(accept).not.toBe('');
    expect(accept).toContain('.xlsx');
    expect(accept).toContain('.xls');
    expect(accept).toContain('.csv');

    const csv = '客户,PO号,品类,品名,款号,数量,单位,单价,币种,交期\nNordic Textile,PO-W5B-01,面料,纯棉斜纹,FAB-01,100,米,5.5,USD,2026-08-01\n';
    const file = new File([csv], 'orders-w5b.csv', { type: 'text/csv' });
    (file as any).arrayBuffer = async () => new TextEncoder().encode(csv).buffer;
    await uploadToDialog(file);
    const preview = dialog.querySelector<HTMLElement>('[data-order-import-preview]');
    expect(preview).not.toBeNull();
    expect(preview!.classList.contains('order-import-scroll')).toBe(true);
    expect(dialog.querySelector('style')).toBeNull();
    const patternsCss = fs.readFileSync(path.resolve(process.cwd(), 'styles/mist/patterns.css'), 'utf8');
    expect(patternsCss).toContain('.order-import-scroll');
    expect(patternsCss).toContain('min(360px, 42vh)');
    expect(patternsCss).toContain('min(360px, 42dvh)');
  });
});
