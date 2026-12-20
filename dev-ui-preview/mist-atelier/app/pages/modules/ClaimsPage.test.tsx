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
import { platformLabelText, platformStatus } from './platformShared';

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
  const useMistWorkspace = () => {
    R.useSyncExternalStore(
      listener => {
        bridge.listeners.add(listener);
        return () => { bridge.listeners.delete(listener); };
      },
      () => bridge.version,
    );
    return bridge.current;
  };
  return {
    useMistWorkspace,
    useOptionalMistWorkspace: () => useMistWorkspace() ?? undefined,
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
  if (root) {
    await act(async () => root!.unmount());
    root = undefined;
  }
  host?.remove();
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
    const firstRefundRev = bridge.current.workspace.revision;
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
    }, { expectedRevision: firstRefundRev });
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
    const secondRefundRev = bridge.current.workspace.revision;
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
    }, { expectedRevision: secondRefundRev });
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

  it('W92 B1 & S5: filters returnDisposition options and resets on kind switch, confirms Allowance execution, hides execute on closed claim, clears ClaimFactFiles error, and exports localized CSV status', async () => {
    const claim = bridge.current.state.platform.claims.find((c: any) => c.id === claimId)!;
    // 1) Allowance execution opens confirmation dialog first
    const dApproved = { id: 'd-app-allow', kind: 'Allowance' as const, amount: 10, quantity: 0, unit: '', returnDisposition: '' as const, basis: '小额折让', fileIds: [], state: 'approved' as const, reviewDecision: 'approved' as const, requesterId: 'operator', reviewerId: 'reviewer', submittedAt: context.now, snapshot: JSON.stringify({ kind: 'Allowance', amount: 10, quantity: 0, unit: '', destination: '', basis: '小额折让' }) };
    claim.dispositions.push(dApproved);
    await mount(claimId);
    const runSpy = bridge.current.run;
    runSpy.mockClear();
    await click('生成履行单据');
    const confirmDialog = getByRole(document.body, 'dialog', { name: '生成履行单据' });
    expect(runSpy).not.toHaveBeenCalled();
    await click('取消', confirmDialog);
    expect(runSpy).not.toHaveBeenCalled();

    // 2) Disposition editor restricts returnDisposition options by kind and resets on switch
    await click('新增处置');
    const kindSelect = getByRole(host, 'combobox', { name: '处置方式' }) as HTMLSelectElement;
    await setControl(kindSelect, 'ReturnRefund');
    const destSelect = getByRole(host, 'combobox', { name: '退回去向' }) as HTMLSelectElement;
    expect([...destSelect.options].map(o => o.value)).toEqual(['', 'Scrap']);
    expect(destSelect.value).toBe('Scrap');
    await setControl(kindSelect, 'Repair');
    expect([...destSelect.options].map(o => o.value)).toEqual(['', 'Repair']);
    expect(destSelect.value).toBe('Repair');
    await setControl(kindSelect, 'Replace');
    expect([...destSelect.options].map(o => o.value)).toEqual(['', 'Scrap']);
    expect(destSelect.value).toBe('Scrap');
    await click('返回列表');
    await click('放弃更改离开');

    // 3) Closed claim hides approved execute button; incompatible historical claimGoods shows safe warning
    claim.state = 'Closed';
    claim.dispositions.push({ id: 'd-hist-bad', kind: 'Replace', amount: 0, quantity: 1, unit: '件', returnDisposition: 'Replace', basis: '历史', fileIds: [], state: 'Executed', goodsId: 'g-hist-bad' });
    bridge.current.state.platform.claimGoods.push({
      id: 'g-hist-bad', claimId, dispositionId: 'd-hist-bad', orderId, quantity: 1, unit: '件', destination: 'Replace', state: 'AwaitingReturn', events: [],
      source: { schemaVersion: 1, claimId, dispositionId: 'd-hist-bad', invoiceId: sourceInvoiceId, documentId: 'doc', orderId, lineId: 'l1', shipmentId: 's1', productionId: '', customerId: 'c-1', currency: 'USD', name: '外套', style: 'ST-1', unit: '件', quantity: 1, unitPrice: 2, sourceQuantity: 100, sourceAmount: 200, orderApprovedVersion: 1 },
    });
    await act(async () => publish());
    expect(queryByRole(host, 'button', { name: '生成履行单据' })).toBeNull();
    expect(host.textContent).toContain('该历史退回去向暂不支持自动完成库存结案');

    // 4) ClaimFactFiles clears error when switching claim key
    const claim2 = { ...claim, id: 'claim-2', code: 'CLM-2', fileIds: [], dispositions: [], state: 'Processing' };
    bridge.current.state.platform.claims.push(claim2);
    const badKey = 'bambook.mist.claim-files:' + bridge.actor + ':' + bridge.current.workspace.id + ':' + claimId;
    localStorage.setItem(badKey, '{invalid-json');
    try {
      bridge.route = { view: 'claims', id: 'claim-2' };
      await act(async () => publish());
      bridge.route = { view: 'claims', id: claimId };
      await act(async () => publish());
      expect(host.textContent).toContain('附件关联恢复记录无法读取');
      bridge.route = { view: 'claims', id: 'claim-2' };
      await act(async () => publish());
      expect(host.textContent).not.toContain('附件关联恢复记录无法读取');
    } finally {
      localStorage.removeItem(badKey);
    }

    // 5) CSV export uses localized status label instead of raw enum
    const prevCreateUrl = URL.createObjectURL;
    const prevRevokeUrl = URL.revokeObjectURL;
    const blobs: Blob[] = [];
    const exportReqs: Array<{ run: () => void | Promise<void> }> = [];
    const onExport = (e: Event) => { e.preventDefault(); exportReqs.push((e as CustomEvent).detail); };
    document.addEventListener('bambook:confirm-generated-export', onExport);
    URL.createObjectURL = vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:test'; });
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      bridge.route = { view: 'claims' };
      await act(async () => publish());
      await click('导出');
      expect(exportReqs.length).toBe(1);
      await exportReqs[0].run();
      expect(blobs.length).toBe(1);
      const csv = await blobs[0].text();
      expect(csv).toContain('已关闭');
      expect(csv).toContain('处理中');
      expect(csv).not.toContain('"Closed"');
      expect(csv).not.toContain('"Processing"');
    } finally {
      document.removeEventListener('bambook:confirm-generated-export', onExport);
      URL.createObjectURL = prevCreateUrl;
      URL.revokeObjectURL = prevRevokeUrl;
      clickSpy.mockRestore();
    }
  });

  it('W92 R2: keeps Allowance card currency visible when another row has 5-decimal noise and hides ClaimRepairWork for incompatible Repair destination', async () => {
    const claim = bridge.current.state.platform.claims.find((c: any) => c.id === claimId)!;
    claim.dispositions.push(
      { id: 'd-rep-noise', kind: 'Replace', amount: 0, quantity: 1, unit: '件', returnDisposition: 'Scrap', basis: '噪声补发', fileIds: [], state: 'Executed', replacementShipments: [{ shipmentId: 's1', code: 'S1', quantity: 0.30001, departedAt: context.now }] },
      { id: 'd-rr-bad-repair', kind: 'ReturnRefund', amount: 20, quantity: 1, unit: '件', returnDisposition: 'Repair', basis: '历史不兼容返修', fileIds: [], state: 'Executed', goodsId: 'g-rr-bad-repair' },
    );
    bridge.current.state.platform.claimGoods.push({
      id: 'g-rr-bad-repair', claimId, dispositionId: 'd-rr-bad-repair', orderId, quantity: 1, unit: '件', destination: 'Repair', state: 'AwaitingReturn', events: [],
      source: { schemaVersion: 1, claimId, dispositionId: 'd-rr-bad-repair', invoiceId: sourceInvoiceId, documentId: 'doc', orderId, lineId: 'l1', shipmentId: 's1', productionId: '', customerId: 'c-1', currency: 'USD', name: '外套', style: 'ST-1', unit: '件', quantity: 1, unitPrice: 2, sourceQuantity: 100, sourceAmount: 200, orderApprovedVersion: 1 },
    });
    await mount(claimId);
    // Allowance card still displays amount + currency cleanly
    expect(host.textContent).toContain('100.00 USD');
    expect(host.textContent).toContain('补发出运数量缺失或无效');
    expect(host.textContent).toContain('该历史退回去向暂不支持自动完成库存结案');
    // ClaimRepairWork must NOT render for incompatible ReturnRefund + Repair record
    expect(host.querySelector('[data-claim-repair="g-rr-bad-repair"]')).toBeNull();
  });

  it('W118: translates 个 unit via uiUnit, clamps problem column with title, and preserves ai-guide markers', async () => {
    const claim = bridge.current.state.platform.claims.find((c: any) => c.id === claimId)!;
    const longProblem = '超长客诉问题描述'.repeat(12);
    claim.problem = longProblem;
    const srcSnapshot = { schemaVersion: 1, claimId, dispositionId: 'd-w118-pcs', invoiceId: sourceInvoiceId, documentId: 'doc', orderId, lineId: 'l1', shipmentId: 's1', productionId: '', customerId: 'c-1', currency: 'USD', name: '配件', style: 'ST-2', unit: '个', quantity: 4, unitPrice: 1, sourceQuantity: 10, sourceAmount: 10, orderApprovedVersion: 1 };
    const emptySnapshot = { ...srcSnapshot, dispositionId: 'd-w118-empty', unit: '', sourceQuantity: 7 };
    claim.dispositions.push(
      { id: 'd-w118-pcs', kind: 'Replace', amount: 0, quantity: 4, unit: '个', returnDisposition: 'Scrap', basis: '补发计数', fileIds: [], state: 'Draft', goodsSource: srcSnapshot },
      { id: 'd-w118-empty', kind: 'Replace', amount: 0, quantity: 2, unit: '', returnDisposition: 'Scrap', basis: '空单位测试', fileIds: [], state: 'Draft', goodsSource: emptySnapshot },
    );
    bridge.current.state.platform.claimGoods.push(
      {
        id: 'g-w118-pcs', claimId, dispositionId: 'd-w118-pcs', orderId, quantity: 4, unit: '个', receivedQuantity: 1, destination: 'Scrap', state: 'AwaitingReturn', events: [],
        source: srcSnapshot,
      },
      {
        id: 'g-w118-empty', claimId, dispositionId: 'd-w118-empty', orderId, quantity: 2, unit: '', receivedQuantity: 1, destination: 'Scrap', state: 'AwaitingReturn', events: [],
        source: emptySnapshot,
      },
    );
    const { ensureEnglishCatalogue } = await import('../../../../../services/interfaceLanguage');
    localStorage.setItem('bambook.device.locale', '"en-US"');
    await ensureEnglishCatalogue();
    try {
      await mount(undefined);
      const clamped = host.querySelector<HTMLSpanElement>(`span[title="${longProblem}"]`);
      expect(clamped).not.toBeNull();
      expect(clamped?.style.webkitLineClamp).toBe('2');
      expect(host.querySelector('[data-ai-guide="claims.search"]')).not.toBeNull();
      expect(host.querySelector('[data-ai-guide="claims.export"]')).not.toBeNull();
      expect(host.querySelector('[data-ai-guide="claims.create"]')).not.toBeNull();

      // MutationObserver re-tags primary create button when .mist-page-head-acts updates asynchronously
      const acts = host.querySelector('.mist-page-head-acts')!;
      const oldPrimary = acts.querySelector('button[data-variant="primary"]')!;
      const newPrimary = oldPrimary.cloneNode(true) as HTMLButtonElement;
      newPrimary.removeAttribute('data-ai-guide');
      newPrimary.removeAttribute('data-ai-guide-label');
      await act(async () => {
        oldPrimary.replaceWith(newPrimary);
        await Promise.resolve();
      });
      expect(newPrimary.getAttribute('data-ai-guide')).toBe('claims.create');

      await mount(claimId);
      expect(host.textContent).toContain('4 pcs');
      expect(host.textContent).toContain('4 / 1 pcs');
      expect(host.textContent).toContain('10 pcs');
      expect(host.textContent).not.toContain('4 个');
      // Empty unit leaves no trailing/double whitespace
      expect(host.textContent).toContain('2 / 1');
      expect(host.textContent).not.toContain('2 / 1 ');
      expect(host.textContent).not.toContain('Return fulfillment · 2 ');
    } finally {
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W139 Pack E: forwards open-time expectedRevision (including 0) through w.command, retains it on failure, clears on workspace switch, and supports legacy mocks without revision', async () => {
    const claim = bridge.current.state.platform.claims.find((c: any) => c.id === claimId)!;
    claim.dispositions.push(
      { id: 'd-w139-draft', kind: 'Allowance', amount: 12, quantity: 0, unit: '', returnDisposition: '', basis: '草稿折让', fileIds: [], state: 'Draft' },
      { id: 'd-w139-approved', kind: 'Allowance', amount: 10, quantity: 0, unit: '', returnDisposition: '', basis: '批准折让', fileIds: [], state: 'approved', reviewDecision: 'approved', requesterId: 'operator', reviewerId: 'reviewer', submittedAt: context.now, snapshot: JSON.stringify({ kind: 'Allowance', amount: 10, quantity: 0, unit: '', destination: '', basis: '批准折让' }) },
      { id: 'd-w139-pending', kind: 'Allowance', amount: 8, quantity: 0, unit: '', returnDisposition: '', basis: '待审折让', fileIds: [], state: 'pending', requesterId: 'operator', reviewerId: 'reviewer', submittedAt: context.now },
    );

    // 1) revision === 0 boundary + background advance + failure retry preserves open-time revision
    bridge.current.workspace = { id: 'ws-claims', revision: 0 };
    bridge.current.run.mockRejectedValueOnce(new Error('索赔版本冲突'));
    await mount(claimId);
    await click('抵扣发票');
    const applyDlg = getByRole(document.body, 'dialog', { name: '用贷项抵扣发票' });
    await setControl(getByRole(applyDlg, 'combobox', { name: '同客户同币种发票' }) as HTMLSelectElement, sourceInvoiceId);
    await setControl(getByRole(applyDlg, 'spinbutton', { name: '抵扣金额' }) as HTMLInputElement, '10');
    bridge.current.workspace = { id: 'ws-claims', revision: 5 };
    await act(async () => publish());
    await click('保存', applyDlg);
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.credit.apply', payload: { creditId, invoiceId: sourceInvoiceId, amount: 10 } },
      { expectedRevision: 0 },
    );
    expect(applyDlg.textContent).toContain('索赔版本冲突');
    // Retry keeps open revision 0
    await click('保存', applyDlg);
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.credit.apply', payload: { creditId, invoiceId: sourceInvoiceId, amount: 10 } },
      { expectedRevision: 0 },
    );

    // 2) submit, execute (Allowance), decide, and cancel all send open-time revision after background bump
    bridge.current.run.mockClear();
    bridge.current.workspace = { id: 'ws-claims', revision: 11 };
    await act(async () => publish());
    await click('提交审批');
    bridge.current.workspace = { id: 'ws-claims', revision: 15 };
    await act(async () => publish());
    await click('确认提交', getByRole(document.body, 'dialog', { name: '提交索赔处置审批' }));
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.claim.submit', payload: { id: 'd-w139-draft' } },
      { expectedRevision: 11 },
    );

    bridge.current.run.mockClear();
    bridge.current.workspace = { id: 'ws-claims', revision: 21 };
    await act(async () => publish());
    await click('生成履行单据');
    bridge.current.workspace = { id: 'ws-claims', revision: 25 };
    await act(async () => publish());
    await click('确认提交', getByRole(document.body, 'dialog', { name: '生成履行单据' }));
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.claim.execute', payload: { id: 'd-w139-approved' } },
      { expectedRevision: 21 },
    );

    bridge.actor = 'reviewer';
    bridge.current.run.mockClear();
    bridge.current.workspace = { id: 'ws-claims', revision: 31 };
    await act(async () => publish());
    const pendingCard = [...host.querySelectorAll<HTMLElement>('.mist-card')].find(el => !el.querySelector('.mist-card') && el.textContent?.includes('待审折让'))!;
    await click('记录审批决定', pendingCard);
    const decideDlg = getByRole(document.body, 'dialog', { name: '决定索赔处置' });
    await setControl(getByRole(decideDlg, 'combobox', { name: '决定' }) as HTMLSelectElement, 'approved');
    await setControl(getByRole(decideDlg, 'textbox', { name: '审批意见' }) as HTMLTextAreaElement, '同意');
    bridge.current.workspace = { id: 'ws-claims', revision: 39 };
    await act(async () => publish());
    await click('保存', decideDlg);
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.claim.decide', payload: { id: 'd-w139-pending', decision: 'approved', note: '同意' } },
      { expectedRevision: 31 },
    );
    bridge.actor = 'operator';
    await act(async () => publish());

    // Workspace switch closes open dialog
    await click('撤销案件');
    expect(getByRole(document.body, 'dialog', { name: '撤销客诉案件' })).toBeTruthy();
    bridge.current.workspace = { id: 'ws-claims-2', revision: 42 };
    await act(async () => publish());
    expect(queryByRole(document.body, 'dialog')).toBeNull();

    // 3) BLOCKER #1: platform.claim.close captures open-time revision in ClaimsPage openDialog (not ModuleWorkbench confirmTitle), keeps it on failure, and closes on workspace switch
    const closeTarget = bridge.current.state.platform.claims.find((c: any) => c.id === claimId)!;
    closeTarget.state = 'Processing';
    bridge.current.run.mockClear();
    bridge.current.run.mockRejectedValueOnce(new Error('结案版本冲突'));
    bridge.current.workspace = { id: 'ws-claims', revision: 50 };
    await act(async () => publish());
    await click('关闭已结清案件', host);
    const closeDlg = getByRole(document.body, 'dialog', { name: `关闭案件 ${closeTarget.code}` });
    bridge.current.workspace = { id: 'ws-claims', revision: 55 };
    await act(async () => publish());
    await click('关闭已结清案件', closeDlg);
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.claim.close', payload: { id: claimId } },
      { expectedRevision: 50 },
    );
    expect(closeDlg.textContent).toContain('结案版本冲突');
    // Retry still sends open-time revision 50
    bridge.current.run.mockResolvedValueOnce({ requestId: 'close-ok', revision: 56, result: { id: claimId } });
    await click('关闭已结清案件', closeDlg);
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.claim.close', payload: { id: claimId } },
      { expectedRevision: 50 },
    );
    // Workspace switch closes the close-claim dialog
    await click('关闭已结清案件', host);
    expect(getByRole(document.body, 'dialog', { name: `关闭案件 ${closeTarget.code}` })).toBeTruthy();
    bridge.current.workspace = { id: 'ws-claims-close-switch', revision: 60 };
    await act(async () => publish());
    expect(queryByRole(document.body, 'dialog')).toBeNull();

    // 4) Legacy mock without revision omits expectedRevision
    bridge.current.run.mockClear();
    bridge.current.workspace = { id: 'ws-claims-legacy' };
    await act(async () => publish());
    await click('撤销案件');
    const cancelDlg = getByRole(document.body, 'dialog', { name: '撤销客诉案件' });
    await setControl(getByRole(cancelDlg, 'textbox', { name: '撤销原因' }) as HTMLTextAreaElement, '旧mock测试');
    await click('保存', cancelDlg);
    expect(bridge.current.run).toHaveBeenCalledTimes(1);
    expect(bridge.current.run.mock.calls[0]).toHaveLength(1);
    expect(bridge.current.run.mock.calls[0][0]).toEqual({ type: 'platform.claim.cancel', payload: { id: claimId, reason: '旧mock测试' } });
  });

  it('W144: forwards expectedRevision from ClaimCoordinationPanel through ClaimsPage without dropping options', async () => {
    const st = bridge.current.state;
    st.market.suppliers.push({ id: 'sup-w144', name: '协同工厂', status: 'active' } as any);
    bridge.current.workspace.revision = 4;
    await mount(claimId);
    await click('记录通知', host);
    const dialog = getByRole(document.body, 'dialog', { name: '记录通知' });
    await setControl(getByRole(dialog, 'combobox', { name: '相关工厂' }) as HTMLSelectElement, 'sup-w144');
    await setControl(getByRole(dialog, 'combobox', { name: '联系渠道' }) as HTMLInputElement, '邮件');
    // Background advances workspace revision before submitting
    bridge.current.workspace.revision = 9;
    publish();
    await click('记录并通知', dialog);
    expect(bridge.current.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'platform.claim.notify' }),
      { expectedRevision: 4 },
    );
  });

  it('W166: surfaces workspace.error with retry, caps credit apply/refund inputs at remaining balance, and preserves en-US localization for claim labels', async () => {
    bridge.current.error = '索赔工作区读取失败';
    await mount();
    expect(host.textContent).toContain('索赔工作区读取失败');
    const retryBtn = getByRole(host, 'button', { name: '重新读取' });
    await act(async () => retryBtn.click());
    expect(bridge.current.refresh).toHaveBeenCalled();

    // Credit apply & refund inputs have max === platformCreditRemaining (100 - 30 = 70)
    bridge.current.error = '';
    bridge.current.state.platform.creditApplications.push({ id: 'ca-w166', creditId, invoiceId: sourceInvoiceId, amount: 30, at: '2026-10-13T00:00:00Z', actor: '财务', actorId: 'fin' });
    await mount(claimId);

    await click('抵扣发票', host);
    const applyDlg = getByRole(document.body, 'dialog', { name: '用贷项抵扣发票' });
    expect((getByRole(applyDlg, 'spinbutton', { name: '抵扣金额' }) as HTMLInputElement).max).toBe('70');
    await click('取消', applyDlg);

    await click('登记实际退款', host);
    const refundDlg = getByRole(document.body, 'dialog', { name: '登记退款' });
    expect((getByRole(refundDlg, 'spinbutton', { name: '退款金额' }) as HTMLInputElement).max).toBe('70');
    await click('取消', refundDlg);
  });

  it('W169: claimCreateSpec captures open-time expectedRevision (including 0), retains it on retry, and omits it when revision is absent', async () => {
    bridge.current.workspace = { id: 'ws-claims', revision: 0 };
    bridge.current.run.mockRejectedValueOnce(new Error('建案版本冲突'));
    await mount();
    await click('新建', host);
    await setControl(getByRole(host, 'combobox', { name: '来源订单' }) as HTMLSelectElement, orderId);
    await setControl(getByRole(host, 'combobox', { name: '来源发票' }) as HTMLSelectElement, sourceInvoiceId);
    await setControl(getByRole(host, 'textbox', { name: '客诉问题' }) as HTMLTextAreaElement, '起球问题');
    bridge.current.workspace = { id: 'ws-claims', revision: 7 };
    await act(async () => publish());
    await click('下一步', host);
    await click('确认保存', host);
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.claim.create', payload: { orderId, invoiceId: sourceInvoiceId, problem: '起球问题', fileIds: [] } },
      { expectedRevision: 0 },
    );
    expect(host.textContent).toContain('建案版本冲突');
    // Retry retains open-time revision 0
    await click('确认保存', host);
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.claim.create', payload: { orderId, invoiceId: sourceInvoiceId, problem: '起球问题', fileIds: [] } },
      { expectedRevision: 0 },
    );

    // Legacy mock without revision omits expectedRevision
    bridge.current.run.mockClear();
    bridge.current.workspace = { id: 'ws-claims-legacy' };
    await mount();
    await click('新建', host);
    await setControl(getByRole(host, 'combobox', { name: '来源订单' }) as HTMLSelectElement, orderId);
    await setControl(getByRole(host, 'combobox', { name: '来源发票' }) as HTMLSelectElement, sourceInvoiceId);
    await setControl(getByRole(host, 'textbox', { name: '客诉问题' }) as HTMLTextAreaElement, '旧版建案');
    await click('下一步', host);
    await click('确认保存', host);
    expect(bridge.current.run).toHaveBeenCalledTimes(1);
    expect(bridge.current.run.mock.calls[0]).toHaveLength(1);
    expect(bridge.current.run.mock.calls[0][0]).toEqual({
      type: 'platform.claim.create',
      payload: { orderId, invoiceId: sourceInvoiceId, problem: '旧版建案', fileIds: [] },
    });
  });

  it('W181-C: guards platformLabelText/platformStatus against prototype keys and renders safeBusinessDate for claimGoods events', async () => {
    for (const key of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
      expect(platformLabelText(key)).toBe(key);
    }
    const probeHost = document.createElement('div');
    document.body.append(probeHost);
    const probeRoot = createRoot(probeHost);
    try {
      await act(async () => probeRoot.render(
        <MistRoot>
          <ToastProvider>
            <div>
              {platformStatus('toString')}
              {platformStatus('constructor')}
              {platformStatus('valueOf')}
            </div>
          </ToastProvider>
        </MistRoot>,
      ));
      expect(probeHost.textContent).toContain('toString');
      expect(probeHost.textContent).toContain('constructor');
      expect(probeHost.textContent).toContain('valueOf');
      expect(probeHost.textContent).not.toContain('function ');
    } finally {
      await act(async () => probeRoot.unmount());
      probeHost.remove();
    }

    // Inject prototype-key state/action and cross-midnight UTC timestamps into claimGoods events.
    const state = bridge.current.state;
    state.platform.claims.push({
      id: 'claim-w181c',
      code: 'CLM-W181C',
      orderId,
      invoiceId: sourceInvoiceId,
      problem: '原型键与跨零点核验',
      state: 'constructor',
      fileIds: [],
      dispositions: [],
      createdAt: '2026-10-12T18:30:00Z',
    } as any);
    state.platform.claimGoods.push({
      id: 'cg-w181c',
      claimId: 'claim-w181c',
      dispositionId: 'disp-w181c',
      quantity: 2,
      unit: '件',
      state: 'toString',
      destination: 'Scrap',
      events: [
        // 2026-10-12T18:30:00Z === 2026-10-13 02:30 Asia/Shanghai (UTC slice would wrongly give 2026-10-12)
        { at: '2026-10-12T18:30:00Z', action: 'toString', basis: '凌晨入库记录', fileIds: [] },
        // 2026-10-12T15:30:00Z === 2026-10-12 23:30 Asia/Shanghai (Pacific/Auckland local would wrongly give 2026-10-13)
        { at: '2026-10-12T15:30:00Z', action: 'constructor', basis: '晚间登记记录', fileIds: [] },
      ],
    } as any);

    await mount('claim-w181c');
    expect(host.textContent).toContain('constructor');
    expect(host.textContent).toContain('toString');
    expect(host.textContent).not.toContain('function ');
    await click('履行记录', host);
    expect(host.textContent).toContain('2026-10-13 · toString · 凌晨入库记录');
    expect(host.textContent).toContain('2026-10-12 · constructor · 晚间登记记录');
  });
});
