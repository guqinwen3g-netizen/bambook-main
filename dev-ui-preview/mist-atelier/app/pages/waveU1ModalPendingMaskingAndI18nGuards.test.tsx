// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { fireEvent, getAllByRole, getByLabelText, getByRole } from '@testing-library/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { Nav } from '../nav';

const store = vi.hoisted(() => ({
  workspace: { id: 'ws-u1', revision: 7 } as { id: string; revision?: number },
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
  permissions: null as string[] | null,
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => store,
  useOptionalMistWorkspace: () => store,
}));
vi.mock('../runtime/auth', () => ({
  useMistSession: () => ({
    user: { id: 'u-ops', name: '测试员', displayName: '测试员' },
    sessionKey: 'sess-u1',
    hasPermission: (scope: string) => store.permissions === null || store.permissions.includes(scope),
    hasRole: () => false,
    canAccessView: () => true,
  }),
  useOptionalMistSession: () => ({
    user: { id: 'u-ops', name: '测试员', displayName: '测试员' },
    sessionKey: 'sess-u1',
    hasPermission: (scope: string) => store.permissions === null || store.permissions.includes(scope),
    hasRole: () => false,
    canAccessView: () => true,
  }),
}));

import { SupplierInvoiceTypeDialog } from './SupplierInvoiceTypeDialog';
import { CompanySealsSection } from './modules/CompanySeals';
import { DevBillingCard } from './DevBilling';
import { MemberHandover } from './MemberHandover';
import { QuoteMarginFloorPanel } from './modules/QuoteMarginFloorPanel';

describe('Wave U1 弹窗 pending 防死锁、手交错配清零与底价线日期边界守卫', () => {
  let host: HTMLDivElement;
  let root: Root | undefined;

  const renderNode = async (node: React.ReactNode) => {
    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'payment-vouchers' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              {node}
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
  };

  beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    setInterfaceLanguage('zh-CN');
    let seq = 1;
    store.state = createMistState({ actorId: 'u-ops', actorName: '测试员', now: '2026-10-15T08:00:00Z', id: () => `u1-${seq++}` }, 'demo');
    store.loading = false;
    store.saving = false;
    store.pending = null;
    store.pendingCreate = null;
    store.error = '';
    store.permissions = null;
    store.run.mockReset();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    setInterfaceLanguage('zh-CN');
    if (root) await act(async () => root!.unmount());
    root = undefined;
    host.remove();
  });

  it('U1 P0-2 / P0-3 / P0-4: workspace.pending 存在时，SupplierInvoiceTypeDialog、CompanySeals 与 DevBilling 弹窗均可正常关闭且保存仍锁定', async () => {
    const onClose = vi.fn();
    store.pending = { requestId: 'req-p', command: { type: 'task.complete', payload: { id: 't1' } } };
    const bill: any = { id: 'bill-1', code: 'AP-1', supplierId: 'sup-1', supplier: '甲厂', invoiceNo: 'INV-1', invoiceType: 'vat-normal', invoiceDate: '2026-10-10', currency: 'CNY', amount: 100, taxAmount: 0, taxRate: '0%', due: '2026-11-10', dueBasis: '月结', state: 'open', lines: [], fileIds: [] };
    await renderNode(<SupplierInvoiceTypeDialog bill={bill} onClose={onClose} />);
    const closeButtons = getAllByRole(document.body, 'button', { name: '关闭' }) as HTMLButtonElement[];
    const footerClose = closeButtons.find(b => b.textContent?.trim() === '关闭')!;
    expect(footerClose.disabled).toBe(false);
    expect((getByRole(document.body, 'button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { footerClose.click(); });
    expect(onClose).toHaveBeenCalledTimes(1);

    // CompanySeals：pending 为真时先打开弹窗（pending 随后进入），取消/关闭按钮必须仍可点击
    store.pending = null;
    await renderNode(<CompanySealsSection canManage />);
    const openBtn = getByRole(document.body, 'button', { name: '登记印章' }) as HTMLButtonElement;
    await act(async () => { openBtn.click(); });
    store.pending = { requestId: 'req-seal', command: { type: 'task.complete', payload: { id: 't2' } } };
    await renderNode(<CompanySealsSection canManage />);
    const sealClose = getAllByRole(document.body, 'button', { name: '关闭' }).find(b => b.textContent?.trim() === '关闭') as HTMLButtonElement;
    expect(sealClose.disabled).toBe(false);
    expect((getByRole(document.body, 'button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { sealClose.click(); });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    // DevBillingCard：打开弹窗后 pending 到达时，关闭仍可用、保存仍禁用
    store.pending = null;
    const dev = store.state!.devs[0];
    await renderNode(<DevBillingCard state={store.state!} dev={dev} disabled={false} pending={false} run={store.run} />);
    const addCharge = getByRole(document.body, 'button', { name: '添加收费项' }) as HTMLButtonElement;
    await act(async () => { addCharge.click(); });
    await renderNode(<DevBillingCard state={store.state!} dev={dev} disabled={false} pending={true} run={store.run} />);
    const devClose = getAllByRole(document.body, 'button', { name: '关闭' }).find(b => b.textContent?.trim() === '关闭') as HTMLButtonElement;
    expect(devClose.disabled).toBe(false);
    expect((getByRole(document.body, 'button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { devClose.click(); });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it('U1 P2-3 + P2-4: MemberHandover 切换原负责人至同人时自动清零新负责人；QuoteMarginFloorPanel 生效日具备 min 属性', async () => {
    const st = store.state!;
    st.customers[0].ownerId = 'u-a';
    st.customers[0].owner = '甲业务';
    const directory = [
      { id: 'u-a', name: '甲业务', groups: ['fabric' as const, 'garment' as const] },
      { id: 'u-b', name: '乙业务', groups: ['fabric' as const, 'garment' as const] },
    ];
    await renderNode(<MemberHandover state={st} directory={directory} busy={false} />);
    const fromSelect = getByLabelText(host, '交接原负责人') as HTMLSelectElement;
    const toSelect = getByLabelText(host, '交接新负责人') as HTMLSelectElement;
    await act(async () => { fireEvent.change(toSelect, { target: { value: 'u-a' } }); });
    expect(toSelect.value).toBe('u-a');
    await act(async () => { fireEvent.change(fromSelect, { target: { value: 'u-a' } }); });
    expect(toSelect.value).toBe('');

    await renderNode(<QuoteMarginFloorPanel />);
    const dateInput = getByLabelText(host, '底价线生效日') as HTMLInputElement;
    expect(dateInput.min).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
