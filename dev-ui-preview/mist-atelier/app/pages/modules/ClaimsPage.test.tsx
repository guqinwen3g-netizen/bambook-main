// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { seedIssuedClaimSource, testClaimNumberConsumer } from '../../../../../server/src/shared/mistClaimTestFixtures';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistInvoice } from '../../../../../server/src/shared/mistWorkspace';
import { mistBankAccountBalances } from '../../../../../server/src/shared/mistWorkspacePure';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { ClaimsPage } from './ClaimsPage';

const bridge = vi.hoisted(() => ({
  current: null as any,
  version: 0,
  listeners: new Set<() => void>(),
  route: { view: 'claims' } as any,
  go: vi.fn(),
  actor: 'operator',
  permissions: null as string[] | null,
}));

vi.mock('../../runtime/workspace', async () => {
  const R = await import('react');
  return {
    useMistWorkspace: () => {
      R.useSyncExternalStore(
        listener => {
          bridge.listeners.add(listener);
          return () => { bridge.listeners.delete(listener); };
        },
        () => bridge.version,
      );
      return bridge.current;
    },
  };
});

vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({
    user: { id: bridge.actor, displayName: bridge.actor },
    sessionKey: 'test-' + bridge.actor,
    hasPermission: (scope: string) => bridge.permissions === null || bridge.permissions.includes(scope),
    hasRole: () => true,
    canAccessView: () => true,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

vi.mock('../../nav', async () => {
  const R = await import('react');
  return {
    useNav: () => {
      R.useSyncExternalStore(
        listener => {
          bridge.listeners.add(listener);
          return () => { bridge.listeners.delete(listener); };
        },
        () => bridge.version,
      );
      return { route: bridge.route, go: bridge.go };
    },
  };
});

let root: Root | undefined, host: HTMLDivElement, context: MistContext, orderId: string, sourceInvoiceId: string, claimId: string, creditId: string;

function publish() {
  bridge.version++;
  bridge.listeners.forEach(listener => listener());
}

function command(value: MistCommand) {
  const next = applyMistCommand(bridge.current.state, value, { ...context, actorId: bridge.actor, actorName: bridge.actor });
  bridge.current.state = next.state;
  bridge.current.workspace.revision++;
  return next;
}

function approveOrder(id: string) {
  const fileId = context.id();
  command({ type: 'files.add', payload: { file: { id: fileId, name: 'written-po.pdf', mimeType: 'application/pdf', size: 4, storageKey: 'fixture/' + fileId, createdAt: context.now } } });
  command({
    type: 'order.governance.saveDraft',
    payload: {
      orderId: id,
      input: { kind: 'external', poNumber: 'PO-' + id, confirmationFileIds: [fileId], internalPurpose: '', receiver: '', paymentMethod: 'TT', depositPercent: 30, preShipmentPercent: 30, paymentNote: 'T/T 30/70', incoterm: 'FOB', deliveryPlace: '上海' },
    },
  });
  command({ type: 'order.governance.submit', payload: { orderId: id } });
  const prev = bridge.actor;
  bridge.actor = 'reviewer';
  command({ type: 'order.governance.decide', payload: { id, decision: 'approved', note: '已核对' } });
  bridge.actor = prev;
}

async function mount(id?: string) {
  bridge.route = { view: 'claims', id };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<MistRoot><ToastProvider><ClaimsPage /></ToastProvider></MistRoot>));
}

async function click(name: string, container: HTMLElement = document.body) {
  await act(async () => getByRole(container, 'button', { name, exact: true }).click());
}

async function setControl(control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    if (control.tagName === 'SELECT') {
      fireEvent.change(control, { target: { value } });
    } else {
      const proto = control.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(control, value);
      control.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  let i = 0;
  const now = '2026-10-14T02:00:00.000Z';
  context = {
    id: () => `clm-${++i}`,
    now,
    actorId: 'operator',
    actorName: 'operator',
    consumeBusinessNumber: testClaimNumberConsumer(now),
    authority: {
      supplier: {},
      claimReviewerId: 'reviewer',
      risk: { all: true, orders: true, customers: true },
      riskReviewerIds: ['reviewer'],
      orderReviewerIds: { garment: ['reviewer'], fabric: ['reviewer'] },
    },
  };
  bridge.actor = 'operator';
  bridge.permissions = null;
  bridge.listeners.clear();
  const state = createMistState(context, 'empty');
  state.customers.push(
    { id: 'c-1', name: '甲客户', code: 'C1', country: '', city: '', industry: '', owner: 'operator', grade: 'A', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 1000, since: '2026-01-01' },
    { id: 'c-2', name: '乙客户', code: 'C2', country: '', city: '', industry: '', owner: 'operator', grade: 'A', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 1000, since: '2026-01-01' },
  );
  bridge.current = {
    state,
    workspace: { id: 'ws-claims', revision: 0 },
    loading: false,
    saving: false,
    pending: null,
    error: '',
    refresh: vi.fn(),
    recover: vi.fn(),
    downloadFile: vi.fn(),
    prepareCreditDocument: vi.fn().mockResolvedValue(undefined),
    issueCreditDocument: vi.fn().mockResolvedValue({}),
    downloadCreditDocument: vi.fn().mockResolvedValue(undefined),
    run: vi.fn(async (value: MistCommand) => {
      const res = command(value);
      publish();
      return { requestId: 'ok', revision: bridge.current.workspace.revision, result: res.result };
    }),
  };
  bridge.go.mockReset().mockImplementation((view: string, id?: string, target?: any) => {
    bridge.route = { view, id, ...target };
    publish();
  });

  const order = command({
    type: 'order.create',
    payload: { type: 'garment', customerId: 'c-1', season: 'AW', currency: 'USD', due: '2030-12-01', ownerId: 'operator', lines: [{ fulfillmentMode: 'cmt', cmtIncludedItems: [], name: '外套', style: 'ST-1', img: 'coat', qty: 100, unit: '件', price: 2 }] },
  });
  orderId = order.result.orderId!;
  approveOrder(orderId);
  const draft = command({ type: 'platform.invoice.save', payload: { orderId, due: '2030-12-01', amount: 200, note: '' } });
  sourceInvoiceId = command({ type: 'platform.invoice.issue', payload: { id: draft.result.id! } }).result.invoiceId as string;
  seedIssuedClaimSource(bridge.current.state, sourceInvoiceId);

  claimId = command({ type: 'platform.claim.create', payload: { orderId, invoiceId: sourceInvoiceId, problem: '色差折让', fileIds: [] } }).result.id!;
  const dispId = command({ type: 'platform.claim.disposition', payload: { claimId, kind: 'Allowance', amount: 100, quantity: 0, unit: '', returnDisposition: '', basis: '客户核实折让', fileIds: [] } }).result.id!;
  command({ type: 'platform.claim.submit', payload: { id: dispId } });
  bridge.actor = 'reviewer';
  command({ type: 'platform.claim.decide', payload: { id: dispId, decision: 'approved', note: '批准' } });
  bridge.actor = 'operator';
  creditId = command({ type: 'platform.claim.execute', payload: { id: dispId } }).result.creditId!;
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  act(() => { setInterfaceLanguage('zh-CN'); });
  localStorage.removeItem('bambook.device.locale');
});

describe('ClaimsPage credit apply & refund alignment', () => {
  it('lists opening, development-fee and sample-fee recognized receivables for the same customer and currency, excludes ineligible invoices, and applies credit end-to-end', async () => {
    const st = bridge.current.state;
    st.devs.push({
      id: 'dev-1', code: 'DEV-1', name: '开发打样', style: 'D-1', owner: 'operator', ownerId: 'operator',
      customer: '甲客户', customerId: 'c-1', due: '2026-11-01', dueRel: '', stage: 1, state: '进行中', tone: 'neutral',
      ver: 'R1', fac: 1, img: 'coat', factory: '', sample: '', fabric: '', goal: '', currentVersionId: '', versionIds: [],
      values: {} as any, fileIds: [], createdAt: context.now, updatedAt: context.now,
    });
    const extraInvoices: MistInvoice[] = [
      { id: 'inv-opening', code: 'OPEN-001', orderId: '', order: '期初', customer: '甲客户', customerId: 'c-1', due: '2026-11-01', amount: 30, open: 30, currency: 'USD', financeStatus: 'confirmed', opening: { originalAmount: 30, note: '期初未结', registeredAt: context.now, registeredBy: '财务' } },
      { id: 'inv-dev', code: 'DEV-INV-1', orderId: '', order: 'DEV-1', customer: '甲客户', devId: 'dev-1', due: '2026-11-05', amount: 25, open: 25, currency: 'USD', financeStatus: 'confirmed' },
      { id: 'inv-sample', code: 'SMP-INV-1', orderId: '', order: 'SR-001', customer: '甲客户', customerId: 'c-1', sampleRequestId: 'sr-1', due: '2026-11-10', amount: 20, open: 20, currency: 'USD', financeStatus: 'confirmed' },
      // Excluded invoices: pending, rejected, voided, zero open, different currency, different customer
      { id: 'inv-pending', code: 'PEND-1', orderId: '', order: 'SR-002', customer: '甲客户', customerId: 'c-1', sampleRequestId: 'sr-2', due: '2026-11-10', amount: 15, open: 15, currency: 'USD', financeStatus: 'pending' },
      { id: 'inv-rejected', code: 'REJ-1', orderId: '', order: 'SR-003', customer: '甲客户', customerId: 'c-1', sampleRequestId: 'sr-3', due: '2026-11-10', amount: 15, open: 15, currency: 'USD', financeStatus: 'rejected' },
      { id: 'inv-void', code: 'VOID-1', orderId: '', order: '期初', customer: '甲客户', customerId: 'c-1', due: '2026-11-01', amount: 15, open: 15, currency: 'USD', financeStatus: 'confirmed', voidedAt: context.now },
      { id: 'inv-zero', code: 'ZERO-1', orderId: '', order: '期初', customer: '甲客户', customerId: 'c-1', due: '2026-11-01', amount: 15, open: 0, currency: 'USD', financeStatus: 'confirmed' },
      { id: 'inv-eur', code: 'EUR-1', orderId: '', order: '期初', customer: '甲客户', customerId: 'c-1', due: '2026-11-01', amount: 40, open: 40, currency: 'EUR', financeStatus: 'confirmed', opening: { originalAmount: 40, note: '', registeredAt: context.now, registeredBy: '财务' } },
      { id: 'inv-other-cust', code: 'OTHER-1', orderId: '', order: '期初', customer: '乙客户', customerId: 'c-2', due: '2026-11-01', amount: 40, open: 40, currency: 'USD', financeStatus: 'confirmed', opening: { originalAmount: 40, note: '', registeredAt: context.now, registeredBy: '财务' } },
    ];
    st.invoices.push(...extraInvoices);

    await mount(claimId);
    await click('抵扣发票');
    const dialog = getByRole(document.body, 'dialog', { name: '用贷项抵扣发票' });
    const select = getByRole(dialog, 'combobox', { name: '同客户同币种发票' }) as HTMLSelectElement;
    const optionValues = [...select.options].map(o => o.value);
    expect(optionValues).toEqual(expect.arrayContaining([sourceInvoiceId, 'inv-opening', 'inv-dev', 'inv-sample']));
    for (const excluded of ['inv-pending', 'inv-rejected', 'inv-void', 'inv-zero', 'inv-eur', 'inv-other-cust']) {
      expect(optionValues).not.toContain(excluded);
    }

    // Apply credit to opening, development fee, and sample fee receivables
    await setControl(select, 'inv-opening');
    await setControl(getByRole(dialog, 'spinbutton', { name: '抵扣金额' }) as HTMLInputElement, '30');
    await click('保存', dialog);
    expect(bridge.current.state.invoices.find((i: MistInvoice) => i.id === 'inv-opening')?.open).toBe(0);

    await click('抵扣发票');
    const dialog2 = getByRole(document.body, 'dialog', { name: '用贷项抵扣发票' });
    await setControl(getByRole(dialog2, 'combobox', { name: '同客户同币种发票' }) as HTMLSelectElement, 'inv-dev');
    await setControl(getByRole(dialog2, 'spinbutton', { name: '抵扣金额' }) as HTMLInputElement, '25');
    await click('保存', dialog2);
    expect(bridge.current.state.invoices.find((i: MistInvoice) => i.id === 'inv-dev')?.open).toBe(0);

    await click('抵扣发票');
    const dialog3 = getByRole(document.body, 'dialog', { name: '用贷项抵扣发票' });
    await setControl(getByRole(dialog3, 'combobox', { name: '同客户同币种发票' }) as HTMLSelectElement, 'inv-sample');
    await setControl(getByRole(dialog3, 'spinbutton', { name: '抵扣金额' }) as HTMLInputElement, '20');
    await click('保存', dialog3);
    expect(bridge.current.state.invoices.find((i: MistInvoice) => i.id === 'inv-sample')?.open).toBe(0);
  });

  it('offers active currency-matched bank accounts in the refund modal dialog, passes accountId to deduct balance, and updates options when date changes', async () => {
    const st = bridge.current.state;
    st.bankAccounts = [
      { id: 'ba-usd-1', code: 'BA-USD-1', name: '美元主户', bankName: '中国银行', accountNo: '45670001', currency: 'USD', openingDate: '2026-01-01', openingBalance: 500, createdAt: context.now, actor: '财务' },
      { id: 'ba-usd-closed', code: 'BA-USD-C', name: '已销美元户', bankName: '中国银行', accountNo: '45670002', currency: 'USD', openingDate: '2026-01-01', openingBalance: 0, createdAt: context.now, actor: '财务', closed: { date: '2026-09-01', at: context.now, actor: '财务', reason: '销户' } },
      { id: 'ba-cny-1', code: 'BA-CNY-1', name: '人民币户', bankName: '工商银行', accountNo: '62220001', currency: 'CNY', openingDate: '2026-01-01', openingBalance: 1000, createdAt: context.now, actor: '财务' },
      { id: 'ba-usd-future', code: 'BA-USD-F', name: '未来美元户', bankName: '招商银行', accountNo: '45670009', currency: 'USD', openingDate: '2099-01-01', openingBalance: 0, createdAt: context.now, actor: '财务' },
    ];

    await mount(claimId);
    await click('登记实际退款');
    const dialog = getByRole(document.body, 'dialog', { name: '登记退款' });
    const accountSelect = getByRole(dialog, 'combobox', { name: '付款账户' }) as HTMLSelectElement;
    expect([...accountSelect.options].map(o => o.value)).toEqual(['', 'ba-usd-1']);
    // Sole matching active account is preselected
    expect(accountSelect.value).toBe('ba-usd-1');

    const dateInput = dialog.querySelector<HTMLInputElement>('input[type="date"]')!;
    await setControl(dateInput, '2026-10-14');
    await setControl(getByRole(dialog, 'spinbutton', { name: '退款金额' }) as HTMLInputElement, '15');
    await setControl(getByRole(dialog, 'textbox', { name: '付款凭据' }) as HTMLInputElement, 'TT-REFUND-1');
    await click('保存', dialog);

    expect(bridge.current.run).toHaveBeenLastCalledWith({
      type: 'platform.credit.refund',
      payload: { creditId, amount: 15, date: '2026-10-14', reference: 'TT-REFUND-1', accountId: 'ba-usd-1' },
    });
    const pv = bridge.current.state.payments.at(-1);
    expect(pv).toMatchObject({ amount: 15, currency: 'USD', accountId: 'ba-usd-1' });
    const usdBal = mistBankAccountBalances(bridge.current.state).accounts.find(a => a.account.id === 'ba-usd-1');
    expect(usdBal?.balance).toBe(485);

    // Add a second active USD account with later openingDate; verify empty default + date-driven fallback + optional omission
    bridge.current.state.bankAccounts.push({
      id: 'ba-usd-2', code: 'BA-USD-2', name: '美元副户', bankName: '汇丰银行', accountNo: '45670003', currency: 'USD', openingDate: '2026-05-01', openingBalance: 300, createdAt: context.now, actor: '财务',
    });
    await act(async () => publish());
    await click('登记实际退款');
    const dialog2 = getByRole(document.body, 'dialog', { name: '登记退款' });
    const accountSelect2 = getByRole(dialog2, 'combobox', { name: '付款账户' }) as HTMLSelectElement;
    expect([...accountSelect2.options].map(o => o.value)).toEqual(['', 'ba-usd-1', 'ba-usd-2']);
    expect(accountSelect2.value).toBe('');

    await setControl(accountSelect2, 'ba-usd-2');
    expect(accountSelect2.value).toBe('ba-usd-2');
    // Move date before ba-usd-2 openingDate -> ba-usd-2 removed, sole remaining ba-usd-1 auto-selected
    await setControl(dialog2.querySelector<HTMLInputElement>('input[type="date"]')!, '2026-04-01');
    expect([...accountSelect2.options].map(o => o.value)).toEqual(['', 'ba-usd-1']);
    expect(accountSelect2.value).toBe('ba-usd-1');

    // Explicitly choose "暂不指定" -> omits accountId from payload
    await setControl(accountSelect2, '');
    await setControl(getByRole(dialog2, 'spinbutton', { name: '退款金额' }) as HTMLInputElement, '5');
    await setControl(getByRole(dialog2, 'textbox', { name: '付款凭据' }) as HTMLInputElement, 'TT-REFUND-2');
    await click('保存', dialog2);
    expect(bridge.current.run).toHaveBeenLastCalledWith({
      type: 'platform.credit.refund',
      payload: { creditId, amount: 5, date: '2026-04-01', reference: 'TT-REFUND-2' },
    });
    expect(queryByRole(document.body, 'dialog')).toBeNull();
  });

  it('refreshes labels and claimCreateSpec cleanly across zh-CN <-> en-US language switches without double-wrapping title', async () => {
    try {
      setInterfaceLanguage('zh-CN');
      await mount();
      expect(host.textContent).toContain('售后索赔');

      await act(async () => {
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });
      expect(host.textContent).not.toContain('售后索赔');
      expect(host.textContent).not.toContain('Claims记录');
      expect(host.textContent).not.toContain('搜索Claims');
      const search = host.querySelector<HTMLInputElement>('.mist-search input');
      expect(search).toBeTruthy();
      expect(search!.placeholder).not.toContain('搜索Claims');
      expect(search!.placeholder).not.toMatch(/[\u4e00-\u9fff]/);
      expect(host.textContent).not.toContain(' 条');

      // Empty state in EN must not produce mixed Chinese/English like "No Claims记录 yet"
      bridge.current.state.platform.claims = [];
      await act(async () => publish());
      expect(host.textContent).not.toContain('Claims记录');
      expect(host.textContent).not.toContain('售后索赔记录');
      expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/);

      await act(async () => {
        setInterfaceLanguage('zh-CN');
      });
      expect(host.textContent).toContain('售后索赔');
    } finally {
      act(() => { setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W81: locks claim write actions under pendingCreate, avoids undefined reviewer match, and exposes disabledReason title on rowActions', async () => {
    const claim = bridge.current.state.platform.claims.find((c: any) => c.id === claimId)!;
    claim.dispositions.push({ id: 'd-pending-undef', kind: 'Allowance', amount: 10, quantity: 0, unit: '', returnDisposition: '', basis: 'test', fileIds: [], state: 'pending' });
    claim.dispositions.push({ id: 'd-draft', kind: 'Allowance', amount: 5, quantity: 0, unit: '', returnDisposition: '', basis: 'draft', fileIds: [], state: 'Draft' });
    const prevActor = bridge.actor;
    bridge.actor = '';
    bridge.current.pendingCreate = { id: 'pc-1' };
    try {
      await mount(claimId);
      // Empty user id must not match undefined reviewerId
      expect(queryByRole(host, 'button', { name: '记录审批决定' })).toBeNull();
      // pendingCreate must lock write buttons
      const submitBtn = getByRole(host, 'button', { name: '提交审批' }) as HTMLButtonElement;
      expect(submitBtn.disabled).toBe(true);
      const editBtn = getByRole(host, 'button', { name: '编辑草稿' }) as HTMLButtonElement;
      expect(editBtn.disabled).toBe(true);
      // rowActions disabledReason title
      bridge.current.pendingCreate = null;
      claim.state = 'Closed';
      await act(async () => publish());
      const addDispBtn = getByRole(host, 'button', { name: '新增处置' }) as HTMLButtonElement;
      expect(addDispBtn.disabled).toBe(true);
      expect(addDispBtn.title).toContain('案件已结束');
    } finally {
      bridge.actor = prevActor;
      bridge.current.pendingCreate = null;
    }
  });
});
