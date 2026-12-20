// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByLabelText, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { createMistState } from '../../../../../server/src/shared/mistWorkspace';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { BatchPurchaseEditor, supplierBatchDefaults } from './BatchPurchaseEditor';

const optionalWorkspace = vi.hoisted(() => ({ current: undefined as { workspace?: { id?: string; revision?: number } } | undefined }));
const optionalSession = vi.hoisted(() => ({ current: null as { sessionKey?: string; user?: { id?: string } } | null }));
vi.mock('../../runtime/workspace', () => ({ useOptionalMistWorkspace: () => optionalWorkspace.current }));
vi.mock('../../runtime/auth', () => ({ useOptionalMistSession: () => optionalSession.current }));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function setValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  act(() => {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    if (!(el instanceof HTMLSelectElement)) el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function makeState() {
  const state = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-13T10:00:00Z', actorName: '采购员' }, 'empty');
  state.market.suppliers.push(
    { id: 'sup-overseas', code: 'S-OV', name: 'Vietnam Loom Ltd', type: '工厂', country: 'Vietnam', defaultCurrency: 'USD', address: '', capabilities: '', capacity: 1000, capacityUnit: '件', leadDays: 20, status: 'active', blockReason: '', createdAt: '2026-01-01', updatedAt: '2026-01-01' } as any,
    { id: 'sup-domestic', code: 'S-CN', name: '嘉兴针织厂', type: '工厂', country: '中国', defaultCurrency: 'CNY', address: '', capabilities: '', capacity: 1000, capacityUnit: '件', leadDays: 15, status: 'active', blockReason: '', createdAt: '2026-01-01', updatedAt: '2026-01-01' } as any,
  );
  state.orders.push({
    id: 'o-1',
    code: 'SO-2601',
    type: 'garment',
    customerId: 'c-1',
    customer: 'Nordic Buyer',
    currency: 'USD',
    amount: 10000,
    due: '2026-12-20',
    governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-1' } },
  } as any);
  state.orderLines.push(
    { id: 'l-1', orderId: 'o-1', name: '羊毛大衣', style: 'CT-101', img: 'coat', qty: 100, unit: '件', price: 60, made: 0, qc: 0, fulfillmentMode: 'full_package', cmtIncludedItems: [] },
    { id: 'l-2', orderId: 'o-1', name: '羊绒针织衫', style: 'KN-202', img: 'knit', qty: 80, unit: '件', price: 45, made: 0, qc: 0, fulfillmentMode: 'full_package', cmtIncludedItems: [] },
    { id: 'l-3', orderId: 'o-1', name: '亚麻衬衫', style: 'SH-303', img: 'shirt', qty: 60, unit: '件', price: 30, made: 0, qc: 0, fulfillmentMode: 'full_package', cmtIncludedItems: [] },
  );
  state.fulfillment.purchases.push({
    id: 'po-hist',
    code: 'PO-HIST-1',
    orderId: 'o-1',
    lineId: 'l-old',
    kind: 'finished',
    supplierId: 'sup-overseas',
    supplier: 'Vietnam Loom Ltd',
    description: '历史款',
    quantity: 50,
    unit: '件',
    price: 20,
    currency: 'USD',
    due: '2026-10-01',
    terms: '30%定金，出货前付清',
    destination: '指定仓库',
    note: '',
    state: 'approved',
    received: 50,
    createdAt: '2026-09-01T00:00:00Z',
    updatedAt: '2026-09-10T00:00:00Z',
  } as any);
  return state;
}

it('W13: derives supplier defaultCurrency & recent payment terms, filters lines with SearchField, and batch-fills unit price without bypassing validation', async () => {
  const state = makeState();
  expect(supplierBatchDefaults(state, 'sup-overseas')).toEqual({ currency: 'USD', terms: '30%定金，出货前付清' });
  expect(supplierBatchDefaults(state, 'sup-domestic')).toEqual({ currency: 'CNY', terms: undefined });

  const run = vi.fn(async () => ({ result: { id: 'po-new', groupCode: 'BPO-1' } }));
  act(() => root.render(
    <MistRoot>
      <ToastProvider>
        <BatchPurchaseEditor state={state} domain="garment" entry="purchase" day="2026-10-13" run={run} onCancel={vi.fn()} onCreated={vi.fn()} />
      </ToastProvider>
    </MistRoot>,
  ));

  // 1. 选择境外供应商自动带出 USD + 最近同供应商采购付款条件
  setValue(getByLabelText(host, '采购内容') as HTMLSelectElement, 'finished');
  const supplierSelect = getByLabelText(host, '供应商') as HTMLSelectElement;
  const currencyInput = getByLabelText(host, '币种') as HTMLSelectElement;
  expect(currencyInput.value).toBe('CNY');
  setValue(supplierSelect, 'sup-overseas');
  expect(currencyInput.value).toBe('USD');
  expect((getByLabelText(host, '付款条件（手动填写）') as HTMLInputElement).value).toBe('30%定金，出货前付清');

  // 切换至无历史采购的境内供应商（未手改币种与付款条件）自动回切 CNY 并清空上家付款条件，避免跨供应商串带
  setValue(supplierSelect, 'sup-domestic');
  expect(currencyInput.value).toBe('CNY');
  expect((getByLabelText(host, '付款条件') as HTMLSelectElement).value).toBe('');
  expect(host.querySelector('[aria-label="付款条件（手动填写）"]')).toBeNull();
  expect(host.textContent).not.toContain('采购合同须以人民币');

  // 切回境外供应商带出 USD/条款，再清空供应商时未手改的币种与付款条件同步重置
  setValue(supplierSelect, 'sup-overseas');
  expect(currencyInput.value).toBe('USD');
  expect((getByLabelText(host, '付款条件（手动填写）') as HTMLInputElement).value).toBe('30%定金，出货前付清');
  setValue(supplierSelect, '');
  expect(currencyInput.value).toBe('CNY');
  expect((getByLabelText(host, '付款条件') as HTMLSelectElement).value).toBe('');

  // 手动改币种为 USD 后切回境内供应商不强覆盖手改值，且 liveIssue 依然照常拦截
  setValue(currencyInput, 'USD');
  setValue(supplierSelect, 'sup-domestic');
  expect(currencyInput.value).toBe('USD');
  expect(host.textContent).toContain('采购合同须以人民币');

  // 切回境外供应商，币种合规
  setValue(supplierSelect, 'sup-overseas');
  expect(host.textContent).not.toContain('采购合同须以人民币');

  // 2. SearchField 按款号/品名过滤，清空后恢复
  const search = host.querySelector('input[placeholder*="搜索订单"]') as HTMLInputElement;
  setValue(search, 'KN-202');
  const table = getByRole(host, 'table', { name: '来源订单条目' });
  expect(table.textContent).toContain('KN-202');
  expect((getByLabelText(table, 'SO-2601 羊绒针织衫 品名') as HTMLInputElement).value).toContain('羊绒针织衫');
  expect(table.textContent).not.toContain('CT-101');

  setValue(search, 'NO-SUCH-STYLE');
  expect(table.textContent).toContain('没有匹配的订单条目');
  await act(async () => getByRole(host, 'button', { name: '清空搜索' }).click());
  expect(table.textContent).toContain('CT-101');

  // 3. 勾选前两项并批量填入统一单价
  const checks = [...table.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  expect(checks).toHaveLength(3);
  await act(async () => checks[0].click());
  await act(async () => checks[1].click());
  const batchPriceInput = getByLabelText(host, '批量填入统一单价') as HTMLInputElement;
  const applyBtn = getByRole(host, 'button', { name: '批量填单价' }) as HTMLButtonElement;
  expect(applyBtn.disabled).toBe(true);
  setValue(batchPriceInput, '25.5');
  expect(applyBtn.disabled).toBe(false);
  await act(async () => applyBtn.click());
  expect((getByLabelText(host, 'SO-2601 羊毛大衣 单价') as HTMLInputElement).value).toBe('25.5');
  expect((getByLabelText(host, 'SO-2601 羊绒针织衫 单价') as HTMLInputElement).value).toBe('25.5');
  expect((getByLabelText(host, 'SO-2601 亚麻衬衫 单价') as HTMLInputElement).value).toBe('');
  expect(host.textContent).toContain('4,590.00 USD');
  expect(queryByRole(host, 'alert')).toBeNull();
});

it('W14: guards unsaved batch purchase edits on cancel and skips guard after save', async () => {
  const state = makeState();
  const onCancel = vi.fn(), onCreated = vi.fn();
  const run = vi.fn(async () => ({ result: { id: 'po-batch-1', groupCode: 'BPO-9' } }));

  act(() => root.render(
    <MistRoot>
      <ToastProvider>
        <BatchPurchaseEditor state={state} domain="garment" entry="purchase" day="2026-10-13" run={run} onCancel={onCancel} onCreated={onCreated} />
      </ToastProvider>
    </MistRoot>,
  ));

  // 干净态直接取消不弹窗
  await act(async () => getByRole(host, 'button', { name: '采购管理' }).click());
  expect(queryByRole(document.body, 'dialog')).toBeNull();
  expect(onCancel).toHaveBeenCalledTimes(1);
  onCancel.mockClear();

  // 修改交付地点后取消弹出未保存确认框
  setValue(getByLabelText(host, '主要交付地点') as HTMLInputElement, '上海仓库');
  await act(async () => getByRole(host, 'button', { name: '采购管理' }).click());
  const dialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  expect(onCancel).not.toHaveBeenCalled();
  await act(async () => getByRole(dialog, 'button', { name: '继续编辑' }).click());
  expect(queryByRole(document.body, 'dialog')).toBeNull();

  await act(async () => getByRole(host, 'button', { name: '采购管理' }).click());
  await act(async () => getByRole(getByRole(document.body, 'dialog', { name: '离开此页面？' }), 'button', { name: '放弃更改离开' }).click());
  expect(onCancel).toHaveBeenCalledTimes(1);
  onCancel.mockClear();

  // 重新挂载完成保存后不误弹确认框
  act(() => root.unmount());
  root = createRoot(host);
  act(() => root.render(
    <MistRoot>
      <ToastProvider>
        <BatchPurchaseEditor state={state} domain="garment" entry="purchase" day="2026-10-13" run={run} onCancel={onCancel} onCreated={onCreated} />
      </ToastProvider>
    </MistRoot>,
  ));
  setValue(getByLabelText(host, '采购内容') as HTMLSelectElement, 'finished');
  setValue(getByLabelText(host, '供应商') as HTMLSelectElement, 'sup-overseas');
  setValue(getByLabelText(host, '主要交付地点') as HTMLInputElement, '上海仓库');
  const table = getByRole(host, 'table', { name: '来源订单条目' });
  const checks = [...table.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  await act(async () => checks[0].click());
  await act(async () => checks[1].click());
  setValue(getByLabelText(host, '批量填入统一单价') as HTMLInputElement, '20');
  await act(async () => getByRole(host, 'button', { name: '批量填单价' }).click());
  await act(async () => getByRole(host, 'button', { name: /保存合并草稿/ }).click());
  expect(queryByRole(document.body, 'dialog')).toBeNull();
  expect(onCreated).toHaveBeenCalledWith('po-batch-1', 'finished');
});

it('W32 (P0-1): supports 3-4 decimal unit prices in batch live subtotals/total and handles >4 decimals without crashing render', async () => {
  const state = makeState();
  const run = vi.fn().mockResolvedValue({ result: { id: 'po-batch-4dec', groupCode: 'CG-2601-01' } });
  const onCreated = vi.fn();
  act(() => root.render(
    <MistRoot>
      <ToastProvider>
        <BatchPurchaseEditor
          state={state}
          domain="garment"
          entry="purchase"
          day="2026-10-20"
          run={run}
          onCancel={vi.fn()}
          onCreated={onCreated}
        />
      </ToastProvider>
    </MistRoot>,
  ));

  const table = getByRole(host, 'table', { name: '来源订单条目' });
  const checks = [...table.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  await act(async () => checks[0].click());
  await act(async () => checks[1].click());

  setValue(getByLabelText(host, 'SO-2601 羊毛大衣 数量') as HTMLInputElement, '10000');
  setValue(getByLabelText(host, 'SO-2601 羊毛大衣 单价') as HTMLInputElement, '0.085');
  setValue(getByLabelText(host, 'SO-2601 羊绒针织衫 数量') as HTMLInputElement, '5000');
  setValue(getByLabelText(host, 'SO-2601 羊绒针织衫 单价') as HTMLInputElement, '0.0325');

  expect(host.textContent).toContain('850.00 CNY');
  expect(host.textContent).toContain('162.50 CNY');
  expect(host.textContent).toContain('1,012.50 CNY');

  // 输入超 4 位小数单价时渲染不崩溃，仅清空无效小计等待修正
  setValue(getByLabelText(host, 'SO-2601 羊毛大衣 单价') as HTMLInputElement, '0.08555');
  expect(host.textContent).toContain('162.50 CNY');
});

function makeFabricState() {
  const state = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-13T10:00:00Z', actorName: '采购员' }, 'empty');
  state.market.suppliers.push(
    { id: 'sup-weave', code: 'S-W', name: '织造坯布厂', type: '工厂', country: '中国', defaultCurrency: 'CNY', address: '', capabilities: '', capacity: 10000, capacityUnit: '米', leadDays: 10, status: 'active', blockReason: '', createdAt: '2026-01-01', updatedAt: '2026-01-01' } as any,
    { id: 'sup-dye', code: 'S-D', name: '湖州印染厂', type: '工厂', country: '中国', defaultCurrency: 'CNY', address: '', capabilities: '', capacity: 10000, capacityUnit: '米', leadDays: 12, status: 'active', blockReason: '', createdAt: '2026-01-01', updatedAt: '2026-01-01' } as any,
  );
  state.orders.push({
    id: 'o-f1',
    code: 'SO-F01',
    type: 'fabric',
    customerId: 'c-1',
    customer: 'Nordic Mill',
    currency: 'CNY',
    amount: 50000,
    due: '2026-12-20',
    governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-F1' } },
  } as any);
  state.orderLines.push(
    { id: 'fl-1', orderId: 'o-f1', name: '全棉斜纹坯布', style: 'TW-01', img: 'fabric', qty: 500, unit: '公斤', price: 40, made: 0, qc: 0 } as any,
    { id: 'fl-2', orderId: 'o-f1', name: '弹力贡缎坯布', style: 'ST-02', img: 'fabric', qty: 800, unit: '米', price: 22, made: 0, qc: 0 } as any,
  );
  return state;
}

it('W46: validates kgPerMetre > 0 for weighed fabric greige rows and forwards stageTerms in saveBatch', async () => {
  const state = makeFabricState();
  const run = vi.fn(async () => ({ result: { id: 'po-greige-1', groupCode: 'BPO-F1' } }));
  const onCreated = vi.fn();
  act(() => root.render(
    <MistRoot>
      <ToastProvider>
        <BatchPurchaseEditor state={state} domain="fabric" entry="purchase" day="2026-10-13" run={run} onCancel={vi.fn()} onCreated={onCreated} />
      </ToastProvider>
    </MistRoot>,
  ));

  setValue(getByLabelText(host, '采购内容') as HTMLSelectElement, 'material:greige');
  setValue(getByLabelText(host, '供应商') as HTMLSelectElement, 'sup-weave');
  setValue(getByLabelText(host, '付款条件') as HTMLSelectElement, '月结 30 天');
  setValue(getByLabelText(host, '主要交付地点') as HTMLInputElement, '直送加工厂');
  setValue(getByLabelText(host, '收货加工厂') as HTMLSelectElement, 'sup-dye');

  const table = getByRole(host, 'table', { name: '来源订单条目' });
  const checks = [...table.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  await act(async () => checks[0].click());
  await act(async () => checks[1].click());
  setValue(getByLabelText(host, 'SO-F01 全棉斜纹坯布 单价') as HTMLInputElement, '35');
  setValue(getByLabelText(host, 'SO-F01 弹力贡缎坯布 单价') as HTMLInputElement, '18');

  // 公斤单位的坯布行有每米重量输入框，米单位行不显示输入框
  const kgInput = getByLabelText(host, 'SO-F01 全棉斜纹坯布 每米重量（公斤/米）') as HTMLInputElement;
  expect(host.querySelector('[aria-label="SO-F01 弹力贡缎坯布 每米重量（公斤/米）"]')).toBeNull();

  // 未填每米重量时阻止提交
  await act(async () => getByRole(host, 'button', { name: /保存合并草稿/ }).click());
  expect(host.textContent).toContain('按公斤采购的坯布须填写每米重量（公斤/米）');
  expect(run).not.toHaveBeenCalled();

  // 填写 <= 0 时同样拦截
  setValue(kgInput, '0');
  await act(async () => getByRole(host, 'button', { name: /保存合并草稿/ }).click());
  expect(host.textContent).toContain('按公斤采购的坯布须填写每米重量（公斤/米）');
  expect(run).not.toHaveBeenCalled();

  // 填写有效每米重量后提交，items[].stageTerms 完整透传
  setValue(kgInput, '0.42');
  await act(async () => getByRole(host, 'button', { name: /保存合并草稿/ }).click());
  expect(run).toHaveBeenCalledWith({
    type: 'fulfillment.procurement.saveBatch',
    payload: expect.objectContaining({
      kind: 'material',
      materialKind: 'greige',
      supplierId: 'sup-weave',
      items: [
        expect.objectContaining({
          lineId: 'fl-1',
          unit: '公斤',
          stageTerms: { kgPerMetre: 0.42, deliverToSupplierId: 'sup-dye' },
        }),
        expect.objectContaining({
          lineId: 'fl-2',
          unit: '米',
          stageTerms: { deliverToSupplierId: 'sup-dye' },
        }),
      ],
    }),
  });
  expect(onCreated).toHaveBeenCalledWith('po-greige-1', 'material');
});

it('W46: exposes fabric processing stage terms and clears deliverToSupplierId when unchecking intermediate', async () => {
  const state = makeFabricState();
  const run = vi.fn(async () => ({ result: { id: 'po-proc-1', groupCode: 'BPO-P1' } }));
  act(() => root.render(
    <MistRoot>
      <ToastProvider>
        <BatchPurchaseEditor state={state} domain="fabric" entry="processing" day="2026-10-13" run={run} onCancel={vi.fn()} onCreated={vi.fn()} />
      </ToastProvider>
    </MistRoot>,
  ));

  // 非前道委外加工默认不展示收货加工厂
  expect(host.querySelector('[aria-label="收货加工厂"]')).toBeNull();
  const lossInput = getByLabelText(host, '约定加工损耗（%）') as HTMLInputElement;
  setValue(lossInput, '4.5');

  const intermediateBox = getByLabelText(host, '前道加工（成品交下一道加工厂）') as HTMLInputElement;
  await act(async () => intermediateBox.click());
  const deliverSelect = getByLabelText(host, '收货加工厂') as HTMLSelectElement;
  setValue(deliverSelect, 'sup-dye');
  expect(deliverSelect.value).toBe('sup-dye');

  // 取消勾选前道加工后隐藏并清空收货加工厂
  await act(async () => intermediateBox.click());
  expect(host.querySelector('[aria-label="收货加工厂"]')).toBeNull();
  await act(async () => intermediateBox.click());
  expect((getByLabelText(host, '收货加工厂') as HTMLSelectElement).value).toBe('');

  setValue(getByLabelText(host, '收货加工厂') as HTMLSelectElement, 'sup-dye');
  setValue(getByLabelText(host, '供应商') as HTMLSelectElement, 'sup-weave');
  setValue(getByLabelText(host, '付款条件') as HTMLSelectElement, '月结 30 天');
  setValue(getByLabelText(host, '主要交付地点') as HTMLInputElement, '直送加工厂');
  const table = getByRole(host, 'table', { name: '来源订单条目' });
  const checks = [...table.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  await act(async () => checks[0].click());
  await act(async () => checks[1].click());
  setValue(getByLabelText(host, 'SO-F01 全棉斜纹坯布 单价') as HTMLInputElement, '8');
  setValue(getByLabelText(host, 'SO-F01 弹力贡缎坯布 单价') as HTMLInputElement, '9');

  await act(async () => getByRole(host, 'button', { name: /保存合并草稿/ }).click());
  expect(run).toHaveBeenCalledWith({
    type: 'fulfillment.procurement.saveBatch',
    payload: expect.objectContaining({
      kind: 'processing',
      items: [
        expect.objectContaining({ lineId: 'fl-1', stageTerms: { lossPercent: 4.5, intermediate: true, deliverToSupplierId: 'sup-dye' } }),
        expect.objectContaining({ lineId: 'fl-2', stageTerms: { lossPercent: 4.5, intermediate: true, deliverToSupplierId: 'sup-dye' } }),
      ],
    }),
  });
});

it('W130: preserves dynamic supplier names in BatchPurchaseEditor vendor and receiving processor selects under en-US', async () => {
  const ctx = { id: () => `bpe-w130-${Math.random()}`, now: '2026-10-13T00:00:00Z', actorName: '采购' };
  const state = createMistState(ctx, 'empty');
  state.orders = [{ id: 'fo-w130', code: 'SO-W130', type: 'fabric', customerId: 'c1', customer: 'Test Customer', state: '已下单', due: '2026-11-30', currency: 'CNY', total: 1000, createdAt: '2026-10-10T00:00:00Z', governance: { status: 'approved' } } as any];
  state.orderLines = [{ id: 'fl-w130', orderId: 'fo-w130', style: 'F-1', name: '斜纹坯布', specification: '', qty: 100, unit: '米', price: 10, amount: 1000, status: 'pending' } as any];
  state.market.suppliers = [
    { id: 'sup-a', code: 'SA', name: '订单管理', type: '面料', country: 'CN', address: '', capabilities: '', capacity: 1000, capacityUnit: '米', leadDays: 7, status: 'active', blockReason: '', contacts: [], fileIds: [], note: '', createdAt: '', updatedAt: '' },
    { id: 'sup-b', code: 'SB', name: '采购管理', type: '染整', country: 'CN', address: '', capabilities: '', capacity: 1000, capacityUnit: '米', leadDays: 7, status: 'active', blockReason: '', contacts: [], fileIds: [], note: '', createdAt: '', updatedAt: '' },
  ];
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    await act(async () => root.render(
      <MistRoot>
        <ToastProvider>
          <BatchPurchaseEditor state={state} domain="fabric" entry="processing" day="2026-10-13" run={vi.fn()} onCancel={vi.fn()} onCreated={vi.fn()} />
        </ToastProvider>
      </MistRoot>,
    ));
    const vendorSelect = getByLabelText(host, 'Vendor') as HTMLSelectElement;
    expect([...vendorSelect.options].map(o => o.textContent)).toEqual(['Please select', '订单管理', '采购管理']);

    const intermediateBox = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(
      el => el.closest('label')?.textContent?.includes('Upstream processing'),
    );
    expect(intermediateBox).toBeTruthy();
    await act(async () => intermediateBox!.click());
    const deliverSelect = getByLabelText(host, 'Receiving processor') as HTMLSelectElement;
    expect([...deliverSelect.options].map(o => o.textContent)).toEqual(['Unspecified', '订单管理', '采购管理']);
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W146: locks opened expectedRevision (incl. 0), retries with original revision on failure, resets on scope switch, and preserves single-arg legacy calls', async () => {
  const prevWs = optionalWorkspace.current;
  const prevSes = optionalSession.current;
  try {
    const state = makeState();
    const run = vi.fn();
    optionalSession.current = { sessionKey: 's1', user: { id: 'buyer-1' } };
    optionalWorkspace.current = { workspace: { id: 'ws-b1', revision: 0 } };
    const renderEditor = () => act(() => root.render(
      <MistRoot>
        <ToastProvider>
          <BatchPurchaseEditor state={state} domain="garment" entry="purchase" day="2026-10-13" run={run} onCancel={vi.fn()} onCreated={vi.fn()} />
        </ToastProvider>
      </MistRoot>,
    ));
    renderEditor();
    setValue(getByLabelText(host, '采购内容') as HTMLSelectElement, 'finished');
    setValue(getByLabelText(host, '供应商') as HTMLSelectElement, 'sup-overseas');
    setValue(getByLabelText(host, '主要交付地点') as HTMLInputElement, '上海仓库');
    const table = getByRole(host, 'table', { name: '来源订单条目' });
    const checks = [...table.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    await act(async () => checks[0].click());
    await act(async () => checks[1].click());
    setValue(getByLabelText(host, '批量填入统一单价') as HTMLInputElement, '20');
    await act(async () => getByRole(host, 'button', { name: '批量填单价' }).click());

    // Advance workspace revision before submit -> MUST still send opened revision 0
    optionalWorkspace.current = { workspace: { id: 'ws-b1', revision: 8 } };
    renderEditor();
    run.mockRejectedValueOnce(new Error('采购保存冲突'));
    await act(async () => getByRole(host, 'button', { name: /保存合并草稿/ }).click());
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'fulfillment.procurement.saveBatch' }),
      { expectedRevision: 0 },
    );
    expect(host.textContent).toContain('采购保存冲突');

    // Retry keeps opened revision 0
    run.mockResolvedValueOnce({ result: { id: 'po-b1' }, revision: 1 });
    await act(async () => getByRole(host, 'button', { name: /保存合并草稿/ }).click());
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'fulfillment.procurement.saveBatch' }),
      { expectedRevision: 0 },
    );

    // Scope switch adopts new workspace revision
    optionalSession.current = { sessionKey: 's2', user: { id: 'buyer-2' } };
    optionalWorkspace.current = { workspace: { id: 'ws-b2', revision: 5 } };
    renderEditor();
    optionalWorkspace.current = { workspace: { id: 'ws-b2', revision: 12 } };
    renderEditor();
    run.mockResolvedValueOnce({ result: { id: 'po-b2' } });
    await act(async () => getByRole(host, 'button', { name: /保存合并草稿/ }).click());
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'fulfillment.procurement.saveBatch' }),
      { expectedRevision: 5 },
    );
  } finally {
    optionalWorkspace.current = prevWs;
    optionalSession.current = prevSes;
  }
});

it('W146 [B3]: advances openedRevisionRef after same-mount save, omits when consumed, and preserves receipt revision across domain switch in same workspace', async () => {
  const prevWs = optionalWorkspace.current;
  const prevSes = optionalSession.current;
  try {
    const state = makeState();
    const run = vi.fn();
    optionalSession.current = { sessionKey: 's-b3', user: { id: 'buyer-b3' } };
    optionalWorkspace.current = { workspace: { id: 'ws-b3', revision: 10 } };
    const renderEditor = (domain: 'garment' | 'fabric' = 'garment') => act(() => root.render(
      <MistRoot>
        <ToastProvider>
          <BatchPurchaseEditor state={state} domain={domain} entry="purchase" day="2026-10-13" run={run} onCancel={vi.fn()} onCreated={vi.fn()} />
        </ToastProvider>
      </MistRoot>,
    ));
    renderEditor('garment');
    setValue(getByLabelText(host, '采购内容') as HTMLSelectElement, 'finished');
    setValue(getByLabelText(host, '供应商') as HTMLSelectElement, 'sup-overseas');
    setValue(getByLabelText(host, '主要交付地点') as HTMLInputElement, '上海仓库');
    const table = getByRole(host, 'table', { name: '来源订单条目' });
    const checks = [...table.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    await act(async () => checks[0].click());
    await act(async () => checks[1].click());
    setValue(getByLabelText(host, '批量填入统一单价') as HTMLInputElement, '20');
    await act(async () => getByRole(host, 'button', { name: '批量填单价' }).click());

    // Save #1 at rev=10, receipt returns 11 while workspace stays at 10
    run.mockResolvedValueOnce({ result: { id: 'po-b3-1' }, revision: 11 });
    await act(async () => getByRole(host, 'button', { name: /保存合并草稿/ }).click());
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'fulfillment.procurement.saveBatch' }),
      { expectedRevision: 10 },
    );

    // Same-mount Save #2 MUST send 11 (NOT stale 10)
    run.mockResolvedValueOnce({ result: { id: 'po-b3-2' } });
    await act(async () => getByRole(host, 'button', { name: /保存合并草稿/ }).click());
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'fulfillment.procurement.saveBatch' }),
      { expectedRevision: 11 },
    );

    // Same-mount Save #3 after receipt-less save -> 11 is consumed while workspace stays 10 -> single-arg call
    run.mockResolvedValueOnce({ result: { id: 'po-b3-3' } });
    await act(async () => getByRole(host, 'button', { name: /保存合并草稿/ }).click());
    expect(run.mock.calls.at(-1)!.length).toBe(1);

    // Switching domain within SAME workspace MUST keep consumedRevisionRef=11 (not regress to stale workspace.revision=10)
    renderEditor('fabric');
    run.mockResolvedValueOnce({ result: { id: 'po-b3-4' } });
    await act(async () => getByRole(host, 'button', { name: /保存合并草稿/ }).click());
    expect(run.mock.calls.at(-1)!.length).toBe(1);

    // Once workspace advances strictly > 11 (to 12), next save sends { expectedRevision: 12 }
    optionalWorkspace.current = { workspace: { id: 'ws-b3', revision: 12 } };
    renderEditor('fabric');
    run.mockResolvedValueOnce({ result: { id: 'po-b3-5' }, revision: 13 });
    await act(async () => getByRole(host, 'button', { name: /保存合并草稿/ }).click());
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'fulfillment.procurement.saveBatch' }),
      { expectedRevision: 12 },
    );
  } finally {
    optionalWorkspace.current = prevWs;
    optionalSession.current = prevSes;
  }
});
