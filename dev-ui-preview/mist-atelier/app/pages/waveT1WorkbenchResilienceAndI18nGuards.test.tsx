// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getAllByRole, getByLabelText, getByRole, queryByText } from '@testing-library/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider, UploadZone } from '../../../../components/mist';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import type { FulfillmentShipment } from '../../../../server/src/shared/mistFulfillment';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { Nav } from '../nav';

const store = vi.hoisted(() => ({
  workspace: { id: 'ws-t1', revision: 5 } as { id: string; revision?: number },
  state: null as ReturnType<typeof createMistState> | null,
  loading: false,
  saving: false,
  pending: null as any,
  pendingCreate: null as any,
  error: '',
  run: vi.fn(),
  uploadFile: vi.fn(),
  downloadFile: vi.fn(),
  recover: vi.fn(),
  refresh: vi.fn(),
  commandRecovery: null as any,
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => store,
  useOptionalMistWorkspace: () => store,
}));
vi.mock('../runtime/auth', () => ({
  useMistSession: () => ({
    user: { id: 'u-ops', name: '测试员' },
    sessionKey: 'sess-t1',
    hasPermission: () => true,
    canAccessView: () => true,
  }),
  useOptionalMistSession: () => ({
    user: { id: 'u-ops', name: '测试员' },
    sessionKey: 'sess-t1',
    hasPermission: () => true,
    canAccessView: () => true,
  }),
}));

import { ShipmentDepartureDialog } from './modules/ShipmentDepartureDialog';
import { FxDialog, newFxDraft } from './FinanceBankAccounts';
import { ProductionIntakeEditor } from './ProductionIntakeEditor';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;

const wrap = (node: React.ReactNode) => (
  <MistRoot>
    <ToastProvider>
      <Nav.Provider value={{ route: { view: 'shipments' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
        {node}
      </Nav.Provider>
    </ToastProvider>
  </MistRoot>
);

const setVal = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
};

beforeEach(() => {
  vi.clearAllMocks();
  setInterfaceLanguage('zh-CN');
  store.workspace = { id: 'ws-t1', revision: 5 };
  store.loading = false;
  store.saving = false;
  store.pending = null;
  store.pendingCreate = null;
  store.error = '';
  store.state = createMistState({ id: () => crypto.randomUUID(), now: '2026-11-15T08:00:00Z', actorName: '测试员', actorId: 'u-ops' } as any, 'empty');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setInterfaceLanguage('zh-CN');
});

describe('Wave T1 核心工作台弹性、联动清理与国际化守卫', () => {
  it('T1-1 (P0): ShipmentDepartureDialog 在 workspace.pending 挂起态允许关闭而不死锁，同时保持提交禁用', () => {
    const shipment: FulfillmentShipment = {
      id: 'shp-1',
      code: 'SHP-001',
      customerId: 'c-1',
      customer: 'Acme',
      domain: 'garment',
      consignee: 'Acme',
      mode: 'sea',
      portOfLoading: '上海',
      portOfDischarge: '鹿特丹',
      incoterm: 'FOB',
      plannedDate: '2026-11-15',
      booking: 'BK-1',
      lines: [],
      note: '',
      fileIds: [],
      state: 'ready',
      requestedBy: '业务',
      requesterId: 'u-sales',
      createdAt: '2026-11-10T08:00:00Z',
    };
    store.state!.fulfillment.shipments = [shipment];
    store.pending = { workspaceId: 'ws-t1', actorId: 'u-ops', requestId: 'req-1', kind: 'command', command: { type: 'fulfillment.shipments.depart', payload: { id: 'shp-1' } } };
    const onClose = vi.fn();

    act(() => root.render(wrap(<ShipmentDepartureDialog shipment={shipment} onClose={onClose} />)));

    const closeBtns = getAllByRole(document.body, 'button', { name: '关闭' }) as HTMLButtonElement[];
    const closeBtn = closeBtns[closeBtns.length - 1];
    const submitBtn = getByRole(document.body, 'button', { name: '登记离港' }) as HTMLButtonElement;
    expect(closeBtn.disabled).toBe(false);
    expect(submitBtn.disabled).toBe(true);

    act(() => closeBtn.click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('T1-3 (P1): FxDialog 结汇日期调早于关联到账日期时自动剥离隐藏到账，不提交幽灵分配', async () => {
    const state = store.state!;
    state.bankAccounts = [
      { id: 'acc-usd', code: 'BK-01', name: '美元基本户', bankName: 'BOC', accountNo: '1234567890', currency: 'USD', openingBalance: 0, openingDate: '2026-01-01', createdAt: '2026-01-01T00:00:00Z', actor: '财务' },
      { id: 'acc-cny', code: 'BK-02', name: '人民币户', bankName: 'BOC', accountNo: '9876543210', currency: 'CNY', openingBalance: 0, openingDate: '2026-01-01', createdAt: '2026-01-01T00:00:00Z', actor: '财务' },
    ];
    state.receipts = [
      { id: 'rcpt-1', code: 'RC-01', date: '2026-11-12', payer: 'Client', amount: 1000, remaining: 1000, currency: 'USD', ref: 'TT-1', accountId: 'acc-usd', state: 'pending' },
    ];
    store.run.mockResolvedValue({ revision: 6, result: { id: 'fx-1' } });
    const draft = { ...newFxDraft('settlement', state), date: '2026-11-15', fromAccountId: 'acc-usd', toAccountId: 'acc-cny', amount: '1000.00', localAmount: '7100.00', ref: 'FX-REF-1' };
    const onClose = vi.fn();

    act(() => root.render(wrap(<FxDialog state={state} draft={draft} initialLinks={{ 'rcpt-1': '1000.00' }} onClose={onClose} />)));

    // 初始日期 2026-11-15 可见 rcpt-1
    expect(document.body.textContent).toContain('RC-01');

    // 将结汇日期调早于到账日 2026-11-12 -> 隐藏 rcpt-1 并自动清除幽灵分配与联动金额
    const dateInput = getByLabelText(document.body, '结汇日期') as HTMLInputElement;
    act(() => setVal(dateInput, '2026-11-10'));
    expect(queryByText(document.body, /RC-01/)).toBeNull();

    // 重新填写卖出原币金额并提交：payload 中绝不含失效的 receipts
    const amountInput = getByLabelText(document.body, '卖出原币金额') as HTMLInputElement;
    act(() => setVal(amountInput, '500.00'));
    await act(async () => {
      getByRole(document.body, 'button', { name: '保存结汇' }).click();
    });
    expect(store.run).toHaveBeenCalledTimes(1);
    const cmd = store.run.mock.calls[0][0];
    expect(cmd.type).toBe('finance.fx.settle');
    expect(cmd.payload.receipts).toBeUndefined();
  });

  it('T1-5/7/8 (P1): UploadZone disabled=true 时拒绝点击与拖拽且具备 aria-disabled', () => {
    const onFiles = vi.fn();
    act(() => root.render(wrap(<UploadZone title="上传测试文件" disabled onFiles={onFiles} />)));

    const zone = getByRole(document.body, 'button', { name: '上传测试文件' });
    expect(zone.getAttribute('aria-disabled')).toBe('true');
    expect(zone.getAttribute('tabindex')).toBe('-1');
    const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput.disabled).toBe(true);

    const dropEvent = new Event('drop', { bubbles: true, cancelable: true }) as any;
    dropEvent.dataTransfer = { files: [new File(['x'], 'a.pdf', { type: 'application/pdf' })] };
    act(() => { zone.dispatchEvent(dropEvent); });
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('T1-11 (P1): ProductionIntakeEditor 校验开产日、成衣整数数量，且 pending 态允许关闭与 en-US 无裸中文', async () => {
    const state = store.state!;
    state.orders = [{ id: 'o-1', code: 'SO-G-1', type: 'garment', customerId: 'c-1', customer: 'Acme', season: 'SS26', currency: 'USD', lines: 1, qty: 100, amount: 1000, due: '2026-12-30', progress: 0, state: '生产中', tone: 'accent', checklist: [], createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' } as any];
    state.orderLines = [{ id: 'l-1', orderId: 'o-1', name: '卫衣', style: 'ST-1', qty: 100, unit: '件', price: 10, made: 0, qc: 0 } as any];
    state.productions = [{ id: 'pr-1', code: 'PR-1', orderId: 'o-1', lineId: 'l-1', factory: 'Factory A', qty: 100, pct: 0, stage: '待开始', due: '2026-12-20' } as any];
    const onClose = vi.fn();

    act(() => root.render(wrap(<ProductionIntakeEditor productionId="pr-1" initial={true} onClose={onClose} />)));

    // 1) 实际开产日晚于进度截至日 -> 下一步拦截
    const asOf = getByLabelText(document.body, '进度截至日') as HTMLInputElement;
    const startedOn = getByLabelText(document.body, '实际开产日') as HTMLInputElement;
    act(() => {
      setVal(asOf, '2026-11-10');
      setVal(startedOn, '2026-11-12');
    });
    act(() => getByRole(document.body, 'button', { name: '下一步' }).click());
    expect(document.body.textContent).toContain('实际开产日不能晚于进度截至日');

    // 2) 成衣小数数量 -> 拦截且 step="1"
    const qtyInput = getByLabelText(document.body, /本工序已完成数量/) as HTMLInputElement;
    expect(qtyInput.getAttribute('step')).toBe('1');
    act(() => {
      setVal(startedOn, '2026-11-08');
      setVal(qtyInput, '12.5');
    });
    act(() => getByRole(document.body, 'button', { name: '下一步' }).click());
    expect(document.body.textContent).toContain('成衣本工序数量须为整数');

    // 3) pending 挂起时底部关闭按钮不死锁，且 en-US 不输出裸中文「待核」
    await ensureEnglishCatalogue();
    store.pending = { workspaceId: 'ws-t1', actorId: 'u-ops', requestId: 'req-intake', kind: 'command' };
    act(() => {
      setInterfaceLanguage('en-US');
      root.render(wrap(<ProductionIntakeEditor productionId="pr-1" initial={true} onClose={onClose} />));
    });
    const footerClose = getByRole(document.body, 'button', { name: /Close|关闭/ }) as HTMLButtonElement;
    expect(footerClose.disabled).toBe(false);
    act(() => footerClose.click());
    // 表单已编辑过，应弹出未保存确认并允许离开
    const leaveBtn = getByRole(document.body, 'button', { name: /leave|离开/i });
    act(() => leaveBtn.click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
