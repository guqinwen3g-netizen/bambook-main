// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByLabelText, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../../components/mist/pageNavigation';
import { ensureEnglishCatalogue, setInterfaceLanguage, uiText } from '../../../../../services/interfaceLanguage';
import { createMistState, type MistCommand, type MistContext, type MistInvoice, type MistReceipt, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import type { FulfillmentCustoms, FulfillmentShipment } from '../../../../../server/src/shared/mistFulfillment';
import { supplierSettlements } from '../../../../../server/src/shared/mistPayables';
import { draftCustomsDeclaration } from '../../../../../server/src/shared/mistCustomsDeclaration';
import { Nav, type Route } from '../../nav';
import { AssistantConversationProvider } from '../../runtime/assistantConversation';

const seam = vi.hoisted(() => ({
  workspace: null as any,
  session: null as any,
  api: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock('../../runtime/workspace', () => ({
  useMistWorkspace: () => seam.workspace,
  useOptionalMistWorkspace: () => seam.workspace ?? undefined,
  mistApiRequest: (...args: any[]) => seam.api(...args),
}));
vi.mock('../../runtime/auth', () => {
  const useMistSession = () => seam.session;
  return { useMistSession, useOptionalMistSession: useMistSession };
});
vi.mock('../../../../../services/authHeaders', () => ({
  getAuthHeaders: () => ({ 'X-Test-Auth': 'ok' }),
}));

import { SettlementConfirmDialog, SettlementDetail, SettlementSubmitDialog } from '../FinanceSettlements';
import { FinancePayables, termsPrepayment } from '../FinancePayables';
import { FinanceMultiAllocate } from '../FinanceMultiAllocate';
import { SettingsPage } from '../SettingsPage';
import { PackingAssortmentDialog } from '../modules/PackingAssortmentDialog';
import { CustomsItemsBlock } from '../modules/CustomsDeclarationPanel';
import { DocumentCenterPage } from '../modules/DocumentCenterPage';
import { AssistantPage } from '../modules/AssistantPage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
let seq = 0;
const go = vi.fn();

const makeCtx = (): MistContext => ({
  id: () => `w33-${++seq}`,
  actorName: '测试财务',
  now: '2026-12-12T04:00:00.000Z',
});

function freshState(): MistState {
  return createMistState(makeCtx(), 'empty');
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function setSelectValue(select: HTMLSelectElement, value: string) {
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  seq = 0;
  go.mockReset();
  seam.api.mockReset();
  seam.fetch.mockReset();
  const state = freshState();
  seam.workspace = {
    state,
    workspace: { id: 'ws-w33', name: '雾织测试公司', revision: 3, ownerId: 'owner-1', access: { role: 'owner', canManageCompany: true } },
    loading: false,
    saving: false,
    error: '',
    pending: null,
    run: vi.fn(async () => ({ requestId: 'req-1', revision: 4, result: {} })),
    refresh: vi.fn(),
    recover: vi.fn(),
    dismissError: vi.fn(),
    uploadFile: vi.fn(),
    downloadFile: vi.fn(async () => undefined),
    readFile: vi.fn(),
    archivedWorkspaces: [],
    refreshArchived: vi.fn(async () => undefined),
    archiveWorkspace: vi.fn(async () => undefined),
    restoreWorkspace: vi.fn(async () => undefined),
  };
  seam.session = {
    user: { id: 'owner-1', displayName: '测试财务' },
    sessionKey: 'sess-w33',
    localMode: false,
    hasPermission: () => true,
    hasRole: () => true,
    canAccessView: () => true,
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  act(() => setInterfaceLanguage('zh-CN'));
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  vi.restoreAllMocks();
});

function renderWithNav(node: React.ReactNode, route: Route = { view: 'payment-vouchers' }) {
  return act(async () => {
    root!.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider
            value={{
              route,
              go,
              theme: 'light',
              toggleTheme: vi.fn(),
              openPalette: vi.fn(),
              openAI: vi.fn(),
            }}
          >
            {node}
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });
}

describe('W33 P1-5: 3–4 decimal purchase unit price display and exact minor-unit math in FinanceSettlements & FinancePayables', () => {
  it('computes termsPrepayment using purchaseContractMinor without IEEE-754 drift', () => {
    // 10000 * 0.0375 = 375.00 CNY; 30% = 112.50
    expect(termsPrepayment({ quantity: 10000, price: 0.0375, terms: '30% 预付，余款月结' })).toBe('112.5');
    // 1.005 * 7 = 7.035 -> half-up 7.04 CNY (bare float 1.005 * 7 * 100 = 703.4999999999999 -> 7.03)
    expect(termsPrepayment({ quantity: 1.005, price: 7, terms: '100% 定金' })).toBe('7.04');
    // 3-decimal fabric unit price
    expect(termsPrepayment({ quantity: 1000, price: 3.455, terms: '定金 20%' })).toBe('691');
    expect(termsPrepayment({ quantity: 100, price: 10, terms: '月结30天' })).toBe('');
  });

  it('displays 0.0375 CNY without rounding to 0.04 and computes exact settlement amount via purchaseLineAmountMinor', async () => {
    const st = seam.workspace.state as MistState;
    st.orders.push({ id: 'ord-1', code: 'SO-1', type: 'garment', customerId: 'cus-1', customer: 'Nordic', currency: 'USD', amount: 1000 } as any);
    st.fulfillment.purchases.push(
      {
        id: 'po-trim',
        code: 'PO-TRIM-1',
        orderId: 'ord-1',
        kind: 'material',
        domain: 'garment',
        supplierId: 'sup-1',
        supplier: '永兴辅料',
        description: '纽扣',
        quantity: 10000,
        unit: '个',
        price: 0.0375,
        currency: 'CNY',
        terms: '30% 预付',
        received: 10000,
        state: 'approved',
        createdAt: '2026-12-01T00:00:00Z',
        actor: '采购员',
      } as any,
      {
        id: 'po-frac',
        code: 'PO-FRAC-1',
        orderId: 'ord-1',
        kind: 'material',
        domain: 'fabric',
        supplierId: 'sup-1',
        supplier: '永兴辅料',
        description: '精纺面料',
        quantity: 1.005,
        unit: '米',
        price: 7,
        currency: 'CNY',
        terms: '100% 定金',
        received: 1.005,
        state: 'approved',
        createdAt: '2026-12-01T00:00:00Z',
        actor: '采购员',
      } as any,
    );
    st.fulfillment.receipts.push(
      { id: 'rec-trim-1', purchaseId: 'po-trim', date: '2026-12-05', location: '主仓', quantity: 10000, rejected: 0, evidence: '送货单1' } as any,
      { id: 'rec-frac-1', purchaseId: 'po-frac', date: '2026-12-05', location: '主仓', quantity: 0.502, rejected: 0, evidence: '送货单A' } as any,
      { id: 'rec-frac-2', purchaseId: 'po-frac', date: '2026-12-06', location: '主仓', quantity: 0.503, rejected: 0, evidence: '送货单B' } as any,
    );
    st.payables = {
      bills: [],
      payments: [],
      allocations: [],
      reversals: [],
      plans: [],
      requests: [],
      deductions: [],
      prepaymentMoves: [],
      settlements: [
        {
          id: 'st-trim',
          code: 'JS-TRIM-1',
          purchaseId: 'po-trim',
          purchaseCode: 'PO-TRIM-1',
          supplierId: 'sup-1',
          supplier: '永兴辅料',
          currency: 'CNY',
          unit: '个',
          price: 0.0375,
          quantity: 10000,
          rejected: 0,
          amount: 375,
          final: true,
          receiptIds: ['rec-trim-1'],
          disputes: [],
          note: '',
          state: 'pending',
          submittedAt: '2026-12-06T00:00:00Z',
          submittedBy: '采购员',
          submitterId: 'buyer-1',
        } as any,
      ],
    };

    // 1. SettlementSubmitDialog for 4-decimal unit price (0.0375 CNY)
    await renderWithNav(
      <SettlementSubmitDialog
        open
        state={st}
        initialPurchaseId="po-trim"
        busy={false}
        canSettle
        failure=""
        onClose={vi.fn()}
        execute={vi.fn()}
        onDone={vi.fn()}
      />,
    );
    const submitDialog = getByRole(document.body, 'dialog', { name: '提交结算' });
    expect(submitDialog.textContent).toContain('0.0375 CNY');
    expect(submitDialog.textContent).not.toContain('0.04 CNY');
    expect(submitDialog.textContent).toContain('375.00 CNY');

    // 2. SettlementSubmitDialog for IEEE-754 float edge (0.502 + 0.503 = 1.005 * 7 = 7.04 CNY)
    await renderWithNav(
      <SettlementSubmitDialog
        open
        state={st}
        initialPurchaseId="po-frac"
        busy={false}
        canSettle
        failure=""
        onClose={vi.fn()}
        execute={vi.fn()}
        onDone={vi.fn()}
      />,
    );
    const fracDialog = getByRole(document.body, 'dialog', { name: '提交结算' });
    await act(async () => {
      getByRole(fracDialog, 'button', { name: '全选可结算' }).click();
    });
    expect(fracDialog.textContent).toContain('7.04 CNY');
    expect(fracDialog.textContent).not.toContain('7.03 CNY');

    // 3. SettlementConfirmDialog & SettlementDetail show 0.0375 CNY (not 0.04 CNY)
    const viewRow = supplierSettlements(st).find(row => row.id === 'st-trim')!;
    await renderWithNav(
      <SettlementConfirmDialog
        settlement={viewRow}
        busy={false}
        canConfirm
        failure=""
        onClose={vi.fn()}
        execute={vi.fn()}
        onDone={vi.fn()}
      />,
    );
    const confirmDialog = getByRole(document.body, 'dialog', { name: '确认结算' });
    expect(confirmDialog.textContent).toContain('0.0375 CNY');
    expect(confirmDialog.textContent).not.toContain('0.04 CNY');

    await renderWithNav(
      <SettlementDetail
        settlement={viewRow}
        state={st}
        me="owner-1"
        busy={false}
        canSettle
        canConfirm
        canBill
        onConfirm={vi.fn()}
        onReason={vi.fn()}
        onBill={vi.fn()}
        onLinkBill={vi.fn()}
        onPurchase={vi.fn()}
      />,
    );
    expect(host.textContent).toContain('0.0375 CNY');
    expect(host.textContent).not.toContain('0.04 CNY');

    // 4. FinancePayables: Register Bill dialog shows 0.0375 CNY; Plan dialog shows 7.04 CNY via purchaseContractMinor
    await renderWithNav(<FinancePayables />, { view: 'payment-vouchers', section: 'payables' });
    await act(async () => {
      getByRole(host, 'button', { name: '登记供应商票据' }).click();
    });
    const billDialog = getByRole(document.body, 'dialog', { name: '登记供应商票据' });
    setSelectValue(getByLabelText(billDialog, '供应商') as HTMLSelectElement, 'sup-1');
    expect(billDialog.textContent).toContain('0.0375 CNY');
    expect(billDialog.textContent).not.toContain('0.04 CNY');
    await act(async () => {
      getByRole(billDialog, 'button', { name: '取消' }).click();
    });
    const leaveDialog = queryByRole(document.body, 'dialog', { name: '离开此页面？' });
    if (leaveDialog) {
      await act(async () => {
        getByRole(leaveDialog, 'button', { name: '放弃更改离开' }).click();
      });
    }

    await act(async () => {
      getByRole(host, 'button', { name: '登记付款计划' }).click();
    });
    const planDialog = getByRole(document.body, 'dialog', { name: '登记付款计划' });
    const planSelect = getByLabelText(planDialog, '来源合同') as HTMLSelectElement;
    const fracOption = [...planSelect.options].find(opt => opt.value === 'po-frac');
    expect(fracOption?.textContent).toContain('7.04 CNY');
    expect(fracOption?.textContent).not.toContain('7.03 CNY');
  });
});

describe('W33 P2-2: useUnsavedGuard on PackingAssortmentDialog & FinanceMultiAllocate', () => {
  it('guards PackingAssortmentDialog across clean exit, revert-to-clean, dirty cancel/Escape/nav/beforeunload, failure restore and success release', async () => {
    const spec = { sizes: ['S', 'M'], rows: [{ color: '黑色', quantities: [5, 5] }] };
    const onClose = vi.fn();
    const onNavigate = vi.fn();
    let saveImpl: (val: any, applyAll?: boolean) => void | Promise<unknown> = vi.fn();

    function Harness({ readOnly = false }: { readOnly?: boolean }) {
      const nav = usePageNavigationController();
      return (
        <MistRoot>
          <PageNavigationGuardContext.Provider value={nav.register}>
            <button type="button" onClick={() => nav.attempt(onNavigate)}>触发站内导航</button>
            <PackingAssortmentDialog
              carton="CTN-01"
              quantity={10}
              spec={spec}
              value={[{ color: '黑色', size: 'S', quantity: 4 }, { color: '黑色', size: 'M', quantity: 6 }]}
              readOnly={readOnly}
              similarCount={2}
              onClose={onClose}
              onSave={(v, apply) => saveImpl(v, apply)}
            />
          </PageNavigationGuardContext.Provider>
        </MistRoot>
      );
    }

    await act(async () => root!.render(<Harness />));

    // Clean state: cancel and beforeunload pass without confirmation
    const cleanUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);
    await act(async () => {
      getByRole(document.body, 'button', { name: '取消' }).click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // Edit -> dirty -> revert back -> clean (zero false prompt)
    const inputS = getByLabelText(document.body, '黑色 · S 数量') as HTMLInputElement;
    const inputM = getByLabelText(document.body, '黑色 · M 数量') as HTMLInputElement;
    setInputValue(inputS, '5');
    setInputValue(inputS, '4');
    await act(async () => {
      getByRole(document.body, 'button', { name: '取消' }).click();
    });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // Dirty state: change 4/6 -> 5/5 (total still 10)
    setInputValue(inputS, '5');
    setInputValue(inputM, '5');

    // beforeunload prevented
    const dirtyUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    // Escape intercepted -> stay keeps dialog open
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    const guardDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    expect(onClose).toHaveBeenCalledTimes(2);
    await act(async () => {
      getByRole(guardDlg, 'button', { name: '继续编辑' }).click();
    });
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // In-app navigation intercepted -> stay
    await act(async () => {
      getByRole(host, 'button', { name: '触发站内导航' }).click();
    });
    const navGuardDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    expect(onNavigate).not.toHaveBeenCalled();
    await act(async () => {
      getByRole(navGuardDlg, 'button', { name: '继续编辑' }).click();
    });

    // Save rejection calls restore() so subsequent cancel is still guarded
    saveImpl = () => Promise.reject(new Error('save failed'));
    await act(async () => {
      getByRole(document.body, 'button', { name: '确定' }).click();
      await Promise.resolve();
    });
    await act(async () => {
      getByRole(document.body, 'button', { name: '取消' }).click();
    });
    const afterFailGuard = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => {
      getByRole(afterFailGuard, 'button', { name: '继续编辑' }).click();
    });

    // Save success releases guard -> subsequent in-app navigation proceeds without dialog
    saveImpl = vi.fn();
    await act(async () => {
      getByRole(document.body, 'button', { name: '确定' }).click();
    });
    expect(saveImpl).toHaveBeenCalledTimes(1);
    await act(async () => {
      getByRole(host, 'button', { name: '触发站内导航' }).click();
    });
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  });

  it('guards FinanceMultiAllocate across search-only clean, revert-to-clean, dirty cancel/Escape/nav/beforeunload, failure restore and success release', async () => {
    const receipt: MistReceipt = {
      id: 'rc-1', code: 'BR-1', date: '2026-12-01', payer: 'Alpha Co',
      amount: 200, remaining: 200, currency: 'USD', ref: 'TT-1', state: 'unmatched',
    };
    const invoices: MistInvoice[] = [
      { id: 'inv-1', code: 'INV-1', orderId: 'o1', order: 'SO-1', customer: 'Alpha Co', due: '2026-12-20', amount: 100, open: 100, currency: 'USD' },
      { id: 'inv-2', code: 'INV-2', orderId: 'o2', order: 'SO-2', customer: 'Alpha Co', due: '2026-12-25', amount: 100, open: 100, currency: 'USD' },
    ];
    const onClose = vi.fn();
    const onNavigate = vi.fn();
    const onSubmit = vi.fn();

    function Harness({ busy = false }: { busy?: boolean }) {
      const nav = usePageNavigationController();
      return (
        <MistRoot>
          <PageNavigationGuardContext.Provider value={nav.register}>
            <button type="button" onClick={() => nav.attempt(onNavigate)}>触发站内导航</button>
            <FinanceMultiAllocate
              receipt={receipt}
              invoices={invoices}
              busy={busy}
              onClose={onClose}
              onSubmit={onSubmit}
            />
          </PageNavigationGuardContext.Provider>
        </MistRoot>
      );
    }

    await act(async () => root!.render(<Harness busy={false} />));

    // Clean state (even after searching) closes directly with zero warning
    const search = document.body.querySelector<HTMLInputElement>('input[type="search"], input[placeholder*="搜索"]')!;
    setInputValue(search, 'INV-1');
    await act(async () => {
      getByRole(document.body, 'button', { name: '取消' }).click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
    setInputValue(search, '');

    // Type amount then clear back to empty -> clean state, zero false prompt
    const inv1Input = getByLabelText(document.body, 'INV-1 核销金额') as HTMLInputElement;
    setInputValue(inv1Input, '50');
    setInputValue(inv1Input, '');
    await act(async () => {
      getByRole(document.body, 'button', { name: '取消' }).click();
    });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // Dirty state: fill amount -> blocks cancel, Escape, beforeunload, in-app navigation
    setInputValue(inv1Input, '80');
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    const escGuard = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => {
      getByRole(escGuard, 'button', { name: '继续编辑' }).click();
    });

    await act(async () => {
      getByRole(host, 'button', { name: '触发站内导航' }).click();
    });
    const navGuard = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    expect(onNavigate).not.toHaveBeenCalled();
    await act(async () => {
      getByRole(navGuard, 'button', { name: '继续编辑' }).click();
    });

    // Submit with server failure simulated via busy: false -> true -> false (void onSubmit, like FinancePage)
    await act(async () => {
      getByRole(document.body, 'button', { name: '核销 1 张' }).click();
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await act(async () => root!.render(<Harness busy={true} />));
    await act(async () => root!.render(<Harness busy={false} />));

    // After busy drops back while still mounted, guard is restored -> cancel prompts again
    await act(async () => {
      getByRole(document.body, 'button', { name: '取消' }).click();
    });
    const restoredGuard = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => {
      getByRole(restoredGuard, 'button', { name: '放弃更改离开' }).click();
    });
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

describe('W33 P2-3: CustomsItemsBlock error handling & EN, DocumentCenter download error, SettingsPage deep-link sync, AssistantPage EN', () => {
  it('catches synchronous throw and async rejection in CustomsItemsBlock and renders explicit error Banner + localizes EN fields', async () => {
    const st = seam.workspace.state as MistState;
    st.settings.companyProfile = {
      legalName: '雾织贸易有限公司',
      englishName: 'Wuzhi Trading Co., Ltd.',
      address: '上海市静安区测试路1号',
      englishAddress: 'No.1 Test Rd, Shanghai',
      phone: '+86-21-55550000',
      email: 'ops@wuzhi.test',
      taxId: '91310000MA1TEST001',
      customsCode: '3101960001',
      bankName: 'BOC Shanghai',
      bankAccount: '1234567890',
      swift: 'BKCHCNBJ300',
    };
    st.orders.push({ id: 'o-1', code: 'SO-1', type: 'garment', customerId: 'c-1', customer: 'Nordic', currency: 'USD', amount: 1000 } as any);
    st.orderLines.push({ id: 'l-1', orderId: 'o-1', name: '大衣', style: 'COAT-1', img: '', qty: 10, unit: '件', price: 100, made: 10, qc: 10 } as any);
    const ship: FulfillmentShipment = {
      id: 's-1', code: 'SH-1', customerId: 'c-1', customer: 'Nordic', domain: 'garment',
      consignee: 'Nordic DC', mode: 'sea', portOfLoading: '上海', portOfDischarge: 'Hamburg',
      incoterm: 'FOB', plannedDate: '2026-12-20', booking: '',
      lines: [{ orderId: 'o-1', lineId: 'l-1', quantity: 10 }], note: '', fileIds: [],
      state: 'preparing', requestedBy: '业务', requesterId: 'u1', createdAt: '2026-12-01T00:00:00Z',
    };
    st.fulfillment.shipments.push(ship);
    st.fulfillment.packing.push({ id: 'pk-1', shipmentId: 's-1', lineId: 'l-1', carton: '1', quantity: 10, netWeight: 12, grossWeight: 14, volume: 0.2, note: '' });
    st.fulfillment.customsClassifications = [{
      id: 'cls-1', code: 'HS-1', family: 'garment', hsCode: '6201400000', declaredName: '羊毛大衣',
      styles: ['COAT-1'], brandType: '0', preference: '0', elements: ['无品牌', '男式', '机织', '100%羊毛'],
      legalUnit: '件', secondUnit: '千克', note: '', createdAt: '2026-12-01T00:00:00Z', actor: '单证',
    } as any];
    const generated = draftCustomsDeclaration(st, ship);
    expect(generated.blockers).toEqual([]);
    const customs: FulfillmentCustoms = {
      id: 'cd-1', code: 'BG-1', shipmentId: 's-1', status: 'draft', declarationNo: '',
      broker: '外运', hsCode: '6201400000', origin: '中国', tradeMode: '一般贸易',
      declaredAt: '', clearedAt: '', evidence: '', fileIds: [], note: '',
      createdAt: '2026-12-01T00:00:00Z', actor: '单证',
      packages: generated.packages, grossWeight: generated.grossWeight, netWeight: generated.netWeight,
      items: generated.items.map((item, idx) => idx === 0
        ? { ...item, adjusted: { fields: ['declaredName', 'legalQty'], actor: '单证员', at: '2026-12-02T00:00:00Z', reason: '按海关归类细化' } }
        : item),
    };
    st.fulfillment.customs.push(customs);

    const runMock = vi.fn((cmd: MistCommand) => {
      if (cmd.type === 'fulfillment.customs.items') {
        throw new Error('报关资料或来源已更新，请重新打开后核对');
      }
      return Promise.reject(new Error('单据生成服务暂不可用'));
    });

    await renderWithNav(
      <CustomsItemsBlock
        record={customs}
        state={st}
        can
        locked={false}
        run={runMock}
        open={vi.fn()}
        onClassify={vi.fn()}
      />,
    );

    // 1. Synchronous throw on customs.items -> caught, explicit Banner shown
    await act(async () => {
      getByRole(host, 'button', { name: '重新生成商品项' }).click();
    });
    expect(host.textContent).toContain('报关操作未完成');
    expect(host.textContent).toContain('报关资料或来源已更新，请重新打开后核对');

    // 2. Async reject on generate CD & CDA -> caught, explicit Banner shown
    await act(async () => {
      getByRole(host, 'button', { name: '生成报关单草稿' }).click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain('报关操作未完成');
    expect(host.textContent).toContain('单据生成服务暂不可用');

    runMock.mockImplementationOnce(() => Promise.reject(new Error('委托书生成通道异常')));
    await act(async () => {
      getByRole(host, 'button', { name: '生成报关委托书' }).click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain('委托书生成通道异常');

    // 3. en-US localization of adjusted labels, legalUnit / secondUnit, and error banner
    await ensureEnglishCatalogue();
    act(() => setInterfaceLanguage('en-US'));
    await renderWithNav(
      <CustomsItemsBlock
        record={customs}
        state={st}
        can
        locked={false}
        run={runMock}
        open={vi.fn()}
        onClassify={vi.fn()}
      />,
    );
    expect(host.textContent).toContain('Manual adjustment');
    expect(host.textContent).toContain('Declared product name');
    expect(host.textContent).toContain('10 pcs');
    expect(host.textContent).toContain('12 kg');
    expect(host.textContent).not.toContain('件 ·');
    expect(host.textContent).not.toContain('千克');

    // 4. draft.blockers localized and joined with '; ' in en-US
    st.fulfillment.packing = [];
    st.fulfillment.customsClassifications = [];
    await renderWithNav(
      <CustomsItemsBlock
        record={{ ...customs, items: [] }}
        state={st}
        can
        locked={false}
        run={runMock}
        open={vi.fn()}
        onClassify={vi.fn()}
      />,
    );
    expect(host.textContent).toContain('Cannot generate yet');
    expect(host.textContent).not.toContain('；');
  });

  it('surfaces DocumentCenterPage post-generate PDF download errors via FailureNotice & toast instead of silently swallowing', async () => {
    const st = seam.workspace.state as MistState;
    st.settings.companyProfile = {
      legalName: '雾织贸易有限公司',
      englishName: 'Wuzhi Trading Co., Ltd.',
      address: '上海市静安区测试路1号',
      englishAddress: 'No.1 Test Rd, Shanghai',
      phone: '+86-21-55550000',
      email: 'ops@wuzhi.test',
      taxId: '91310000MA1TEST001',
      customsCode: '3101960001',
      bankName: 'BOC Shanghai',
      bankAccount: '1234567890',
      swift: 'BKCHCNBJ300',
    };
    st.orders.push({ id: 'o-doc', code: 'SO-DOC', type: 'garment', customerId: 'c-1', customer: 'Cedar', currency: 'USD', amount: 100 } as any);
    st.orderLines.push({ id: 'l-doc', orderId: 'o-doc', name: '大衣', style: 'COAT-1', img: '', qty: 10, unit: '件', price: 10, made: 10, qc: 10 } as any);
    st.fulfillment.shipments.push({
      id: 's-doc', code: 'SH-DOC', customerId: 'c-1', customer: 'Cedar', domain: 'garment',
      consignee: 'Cedar DC', mode: 'sea', portOfLoading: '上海', portOfDischarge: 'Felixstowe',
      incoterm: 'FOB', plannedDate: '2026-12-28', booking: '',
      lines: [{ orderId: 'o-doc', lineId: 'l-doc', quantity: 10 }], note: '', fileIds: [],
      state: 'preparing', requestedBy: '业务', requesterId: 'u1', createdAt: '2026-12-01T00:00:00Z',
    });
    st.fulfillment.packing.push({ id: 'pk-doc', shipmentId: 's-doc', lineId: 'l-doc', carton: '1', quantity: 10, netWeight: 9, grossWeight: 10, volume: 0.1, note: '' });
    st.files.push({ id: 'file-pdf-1', name: 'CI-SH-DOC.pdf', size: 128, mimeType: 'application/pdf', storageKey: 'w/file-pdf-1', createdAt: '2026-12-01T00:00:00Z' });

    seam.workspace.run.mockResolvedValue({ requestId: 'req-gen', revision: 4, result: { id: 'doc-new', fileId: 'file-pdf-1' } });
    seam.workspace.downloadFile.mockRejectedValue(new Error('PDF 原件下载通道超时'));

    await renderWithNav(<DocumentCenterPage />, { view: 'document-center', section: 's-doc' });
    const genBtn = host.querySelector<HTMLButtonElement>('[data-ai-guide="documents.generate"]')!;
    expect(genBtn).toBeTruthy();
    await act(async () => {
      genBtn.click();
    });
    const genDialog = getByRole(document.body, 'dialog', { name: '生成单据' });
    const dueInput = genDialog.querySelector<HTMLInputElement>('input[type="date"]');
    if (dueInput && !dueInput.value) setInputValue(dueInput, '2027-01-15');
    await act(async () => {
      getByRole(genDialog, 'button', { name: '生成' }).click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(seam.workspace.downloadFile).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain('PDF 原件下载通道超时');
    expect(host.textContent).toContain('原件操作未完成');
  });

  it('hydrates SettingsPage section when nav.route changes in-place without unmounting', async () => {
    seam.session = {
      user: { id: 'owner-1', displayName: '管理员' },
      sessionKey: 'sess-settings',
      localMode: false,
      hasPermission: (scope: string) => scope === 'hr:write',
      hasRole: () => false,
      canAccessView: () => true,
    };

    // Initial mount on 'profile'
    await renderWithNav(<SettingsPage />, { view: 'system-settings', section: 'company' });
    expect(host.textContent).toContain('公司基本设置');

    // Deep-link while already mounted -> switches to 'notify'
    await renderWithNav(<SettingsPage />, { view: 'system-settings', section: 'notify' });
    expect(host.textContent).toContain('QC 报告回传');

    // Manual step click to 'seals'
    const sealsBtn = [...host.querySelectorAll<HTMLButtonElement>('.mist-vsteps button')].find(b => b.textContent?.trim() === '印章')!;
    await act(async () => sealsBtn.click());
    expect(host.textContent).not.toContain('QC 报告回传');

    // Re-clicking same deep-link object with new route identity -> syncs back to 'notify'
    await renderWithNav(<SettingsPage />, { view: 'system-settings', section: 'notify' });
    expect(host.textContent).toContain('QC 报告回传');
  });

  it('localizes AssistantPage invoice reference subtitle in en-US without hardcoded Chinese prefix', async () => {
    await ensureEnglishCatalogue();
    const st = seam.workspace.state as MistState;
    st.invoices.push({
      id: 'inv-asst-1', code: 'INV-ASST-1', orderId: 'o-1', order: 'SO-1',
      customer: 'Nordic Wool', due: '2026-12-31', amount: 500, open: 250, currency: 'USD',
    });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ configured: true }) })));
    seam.api.mockResolvedValue({ platformAvailable: false, items: [], nextCursor: null });

    act(() => setInterfaceLanguage('en-US'));
    await renderWithNav(
      <AssistantConversationProvider scope="sess-w33:ws-w33">
        <AssistantPage />
      </AssistantConversationProvider>,
      { view: 'assistant' },
    );

    const attachLabel = uiText('引用业务记录');
    const attachBtn = getByRole(host, 'button', { name: attachLabel });
    expect(attachBtn).toBeTruthy();
    await act(async () => attachBtn.click());

    const kindSelect = getByLabelText(document.body, uiText('检索对象')) as HTMLSelectElement;
    expect(kindSelect).toBeTruthy();
    setSelectValue(kindSelect, 'invoices');

    const pickRow = document.body.querySelector('.mist-chat-pick');
    expect(pickRow?.textContent).toContain('INV-ASST-1');
    expect(pickRow?.textContent).toContain('250.00 USD');
    expect(pickRow?.textContent).not.toContain('未收');
  });
});
