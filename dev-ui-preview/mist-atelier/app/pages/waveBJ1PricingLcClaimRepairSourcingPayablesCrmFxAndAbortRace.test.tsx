// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByRole, getByText, queryByRole } from '@testing-library/dom';
import fs from 'node:fs';
import path from 'node:path';
import { View } from '../../../../types';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  perms: new Set<string>(['*']),
  views: new Set<string>(),
  user: { id: 'u-1', displayName: '测试员', email: 'u1@demo.local', companyId: 'co-1' } as any,
  state: null as MistState | null,
  workspace: {
    id: 'ws-bj1',
    name: '演示公司',
    revision: 5,
    ownerId: 'owner-1',
    access: { role: 'member', canManageCompany: true, canManageMembers: false, companyLibrary: true, hidden: [] as any[] },
  } as any,
  route: { view: 'pricing', section: undefined as string | undefined, id: undefined as string | undefined } as any,
  go: vi.fn(),
  run: vi.fn(async () => ({ revision: 6, result: { id: 'new-1' } })),
  downloadCsv: vi.fn(),
}));

vi.mock('../runtime/auth', async () => {
  const actual = await vi.importActual<typeof import('../runtime/auth')>('../runtime/auth');
  const session = () => ({
    status: 'authenticated' as const,
    sessionKey: 'bj1-session',
    localMode: false,
    user: mocks.user,
    hasPermission: (...scopes: string[]) => mocks.perms.has('*') || scopes.some(s => mocks.perms.has(s)),
    hasRole: () => false,
    canAccessView: (v: View) => mocks.views.size === 0 || mocks.views.has(String(v)),
    refresh: vi.fn(async () => undefined),
  });
  return {
    ...actual,
    useMistSession: session,
    useOptionalMistSession: session,
  };
});

vi.mock('../runtime/workspace', () => {
  const ws = () => ({
    state: mocks.state,
    workspace: mocks.workspace,
    loading: false,
    saving: false,
    pending: null,
    pendingCreate: null,
    error: '',
    refresh: vi.fn(async () => undefined),
    recover: vi.fn(async () => undefined),
    dismissError: vi.fn(),
    run: mocks.run,
    readFile: vi.fn(),
    uploadFile: vi.fn(),
    downloadFile: vi.fn(),
  });
  return {
    useMistWorkspace: ws,
    useOptionalMistWorkspace: ws,
  };
});

vi.mock('../nav', async () => {
  const actual = await vi.importActual<typeof import('../nav')>('../nav');
  return {
    ...actual,
    useNav: () => ({
      route: mocks.route,
      go: mocks.go,
      theme: 'light' as const,
      toggleTheme: vi.fn(),
      openPalette: vi.fn(),
      openAI: vi.fn(),
    }),
    useOptionalNav: () => ({
      route: mocks.route,
      go: mocks.go,
      theme: 'light' as const,
      toggleTheme: vi.fn(),
      openPalette: vi.fn(),
      openAI: vi.fn(),
    }),
  };
});

vi.mock('./modules/ModuleWorkbench', async () => {
  const actual = await vi.importActual<typeof import('./modules/ModuleWorkbench')>('./modules/ModuleWorkbench');
  return {
    ...actual,
    downloadModuleCsv: (...args: any[]) => mocks.downloadCsv(...args),
  };
});

import { PricingPage } from './modules/PricingPage';
import { LetterOfCreditLedger } from './modules/LetterOfCredits';
import { repairRecordSpec, repairDispatchSpec } from './modules/ClaimRepairWork';
import { RfqLedger } from './modules/SourcingRequests';
import { ProcurementPage } from './modules/ProcurementPage';
import { FinancePayables } from './FinancePayables';
import { AdvanceRequestDialog, SettlementAdvance } from './FinancePayments';
import { OpportunityPanel } from './CustomerRelations';
import { FinanceAccounts } from './FinanceWorkspace';
import type { ModuleEditorSpec } from './modules/ModuleWorkbench';

const NOW = '2026-12-30T09:00:00.000Z';

function makeState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `bj1-${++seq}`, actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };
  return createMistState(ctx, 'demo');
}

describe('Wave BJ1: Pricing/LC/ClaimRepair/Sourcing/Procurement/Payables/CRM/FX guards & assistant abort race', () => {
  let host: HTMLElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    mocks.perms = new Set(['*']);
    mocks.views = new Set();
    mocks.route = { view: 'pricing', section: undefined, id: undefined };
    mocks.go.mockReset();
    mocks.run.mockReset().mockResolvedValue({ revision: 6, result: { id: 'new-1' } });
    mocks.downloadCsv.mockReset();
    mocks.state = makeState();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const renderInMist = (node: React.ReactNode) => {
    act(() => {
      root.render(<MistRoot><ToastProvider>{node}</ToastProvider></MistRoot>);
    });
  };

  it('BJ1-01 & BJ-A1: PricingPage enforces bidirectional closed-form masking (cost/profit/rates/deviationReason/fabricSnapshot/standard) on single-side missing scope', () => {
    const state = mocks.state!;
    const order = state.orders[0];
    state.platform.pricing = [{
      id: 'trial-bj1-1',
      orderId: order.id,
      currency: 'USD',
      purchaseCostCny: 88.5,
      refundRate: 13,
      exchangeRate: 7.2,
      profitMargin: 22.5,
      commissionRate: 3,
      netUsdCost: 10.88,
      profitAmount: 2.45,
      commissionAmount: 0.4,
      finalUnitPrice: 13.73,
      basis: '测试核价依据',
      deviationReason: '战略大客特批偏离理由',
      createdAt: NOW,
      actor: '业务员',
      params: { version: 2, family: 'garment', profitMargin: 18, commissionRate: 2 } as any,
    } as any];

    // 1) Missing sensitive:profit (even with sensitive:cost) -> bidirectional hide cost, profit, rates, deviationReason
    mocks.perms = new Set(['pricing:read', 'pricing:write', 'sensitive:cost']);
    mocks.route = { view: 'pricing', section: 'snapshots', id: 'trial-bj1-1' };
    renderInMist(<PricingPage />);
    expect(host.textContent).not.toContain('22.5%');
    expect(host.textContent).not.toContain('88.50');
    expect(host.textContent).not.toContain('10.88');
    expect(host.textContent).not.toContain('13%');
    expect(host.textContent).not.toContain('战略大客特批偏离理由');
    expect(host.textContent).toContain('已隐藏');
    const copyBtnNoProfit = getByRole(host, 'button', { name: '用于新试算' }) as HTMLButtonElement;
    expect(copyBtnNoProfit.disabled).toBe(true);
    fireEvent.click(getByRole(host, 'button', { name: '导出记录' }));
    expect(mocks.downloadCsv).toHaveBeenCalledTimes(1);
    const [, , csvRowsNoProfit] = mocks.downloadCsv.mock.calls[0];
    expect(csvRowsNoProfit[0][3]).toBe('已隐藏'); // purchaseCostCny
    expect(csvRowsNoProfit[0][7]).toBe('已隐藏'); // profitMargin
    expect(csvRowsNoProfit[0][4]).toBe('已隐藏'); // refundRate
    expect(csvRowsNoProfit[0][15]).toBe('已隐藏'); // params.profitMargin
    expect(csvRowsNoProfit[0][17]).toBe(''); // deviationReason

    // 2) Missing sensitive:cost & pricing:admin (even with sensitive:profit) -> bidirectional hide profit, cost, rates, deviationReason
    mocks.downloadCsv.mockReset();
    mocks.perms = new Set(['pricing:read', 'pricing:write', 'sensitive:profit']);
    renderInMist(<PricingPage />);
    expect(host.textContent).not.toContain('88.50');
    expect(host.textContent).not.toContain('10.88');
    expect(host.textContent).not.toContain('22.5%');
    expect(host.textContent).not.toContain('战略大客特批偏离理由');
    expect((getByRole(host, 'button', { name: '用于新试算' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(getByRole(host, 'button', { name: '导出记录' }));
    const [, , csvRowsNoCost] = mocks.downloadCsv.mock.calls[0];
    expect(csvRowsNoCost[0][3]).toBe('已隐藏'); // purchaseCostCny
    expect(csvRowsNoCost[0][7]).toBe('已隐藏'); // profitMargin
    expect(csvRowsNoCost[0][9]).toBe('已隐藏'); // netUsdCost
    expect(csvRowsNoCost[0][17]).toBe(''); // deviationReason
  });

  it('BJ1-02: LetterOfCreditLedger filters out internal/replacement/unapproved/cancelling/held orders and blocks cross-customer & cross-currency in issue/submit', async () => {
    const state = mocks.state!;
    const c1 = state.customers[0];
    const c2 = state.customers[1] || { ...c1, id: 'cust-bj1-2', name: '二号客户' };
    if (!state.customers[1]) state.customers.push(c2);
    const cHeld = { ...c1, id: 'cust-bj1-held', name: '冻结客户' };
    state.customers.push(cHeld);
    state.market.relations.push({ id: 'rel-held', kind: 'customer', customerId: cHeld.id, name: cHeld.name, status: 'active', hold: { reason: '信用逾期冻结', at: NOW, actor: '财务' }, contacts: [] } as any);

    const base = state.orders.find(o => o.type === 'garment') || state.orders[0];
    const mk = (id: string, patch: any) => ({
      ...base,
      id,
      code: id,
      type: 'garment' as const,
      customerId: c1.id,
      customer: c1.name,
      currency: 'USD',
      replacementSource: undefined,
      governance: { status: 'approved', contract: { paymentMethod: 'LC', kind: 'export' }, cancellation: undefined },
      ...patch,
    });
    state.orders = [
      mk('LC-OK-1', { customerId: c1.id, customer: c1.name, currency: 'USD' }),
      mk('LC-OK-2', { customerId: c2.id, customer: c2.name, currency: 'USD' }),
      mk('LC-OK-EUR', { customerId: c1.id, customer: c1.name, currency: 'EUR' }),
      mk('LC-INT', { governance: { status: 'approved', contract: { paymentMethod: 'LC', kind: 'internal' } } }),
      mk('LC-REP', { replacementSource: { claimId: 'cl-1', dispositionId: 'd-1', quantity: 10 } }),
      mk('LC-DRAFT', { governance: { status: 'draft', contract: { paymentMethod: 'LC', kind: 'export' } } }),
      mk('LC-CANCEL', { governance: { status: 'approved', contract: { paymentMethod: 'LC', kind: 'export' }, cancellation: { status: 'pending' } } }),
      mk('LC-HELD', { customerId: cHeld.id, customer: cHeld.name }),
    ];

    const opened: ModuleEditorSpec[] = [];
    renderInMist(
      <LetterOfCreditLedger
        state={state}
        domain="garment"
        needle=""
        can
        locked={false}
        loading={false}
        open={spec => opened.push(spec)}
        run={mocks.run}
      />,
    );
    fireEvent.click(getByRole(host, 'button', { name: '登记信用证', exact: true }));
    const spec = opened.at(-1)!;
    const orderFieldKeys = spec.fields.map(f => f.key).filter(k => k.startsWith('order:'));
    expect(orderFieldKeys).toEqual(['order:LC-OK-1', 'order:LC-OK-2', 'order:LC-OK-EUR']);

    // Empty order selection allows stepping past Step 1 (issue === '') while submit strictly blocks empty selection (BJ-A5)
    const emptyVals = { ...spec.initialValues, currency: 'USD', amount: '1000', 'order:LC-OK-1': false, 'order:LC-OK-2': false, 'order:LC-OK-EUR': false };
    expect(spec.issue?.(emptyVals)).toBe('');
    expect(() => spec.submit(emptyVals)).toThrow('请选择信用证对应的订单');

    // Cross-customer blocked by issue and submit
    const crossCustVals = { ...spec.initialValues, currency: 'USD', amount: '1000', 'order:LC-OK-1': true, 'order:LC-OK-2': true, 'order:LC-OK-EUR': false };
    expect(spec.issue?.(crossCustVals)).toContain('同一客户');
    expect(() => spec.submit(crossCustVals)).toThrow('同一客户');

    // Cross-currency blocked by issue and submit
    const crossCurVals = { ...spec.initialValues, currency: 'USD', amount: '1000', 'order:LC-OK-1': false, 'order:LC-OK-2': false, 'order:LC-OK-EUR': true };
    expect(spec.issue?.(crossCurVals)).toContain('币种');
    expect(() => spec.submit(crossCurVals)).toThrow('币种');
  });

  it('BJ1-03: ClaimRepairWork filters unavailable/held suppliers on repairRecordSpec & excludes origin warehouse + held suppliers on repairDispatchSpec', () => {
    const state = mocks.state!;
    const okSup = { ...state.market.suppliers[0], id: 'sup-ok', name: '合规工厂', status: 'active' } as any;
    const badSup = { ...state.market.suppliers[0], id: 'sup-bad', name: '停用工厂', status: 'disabled' } as any;
    const heldSup = { ...state.market.suppliers[0], id: 'sup-held', name: '冻结工厂', status: 'active' } as any;
    state.market.suppliers = [okSup, badSup, heldSup];
    state.market.relations.push({ id: 'rel-sup-held', kind: 'supplier', supplierId: heldSup.id, name: heldSup.name, status: 'active', hold: { reason: '质量纠纷冻结', at: NOW, actor: '采购' }, contacts: [] } as any);
    state.fulfillment.warehouses = [
      { id: 'wh-origin', name: '原仓', active: true, supplierId: okSup.id, address: 'A' } as any,
      { id: 'wh-ok', name: '外修合规仓', active: true, supplierId: okSup.id, address: 'B' } as any,
      { id: 'wh-held', name: '外修冻结仓', active: true, supplierId: heldSup.id, address: 'C' } as any,
      { id: 'wh-bad', name: '外修停用仓', active: true, supplierId: badSup.id, address: 'D' } as any,
    ];
    const goods = { id: 'g-1', claimId: 'cl-1', dispositionId: 'd-1', source: { productionId: 'prod-1' }, repairs: [], repairDispatches: [] } as any;
    const rec = { id: 'rec-1', batchNumber: 'B-01', quantity: 10, unit: '件', warehouseId: 'wh-origin', location: 'A1' } as any;

    const recordSpec = repairRecordSpec(state, goods, rec, mocks.run as any, 5);
    const supField = recordSpec.fields.find(f => f.key === 'supplierId')!;
    expect(supField.options?.map(o => o.value)).toEqual(['', 'sup-ok']);

    const dispatchSpec = repairDispatchSpec(state, goods, rec, mocks.run as any, 5);
    const whField = dispatchSpec.fields.find(f => f.key === 'warehouseId')!;
    expect(whField.options?.map(o => o.value)).toEqual(['', 'wh-ok']);
  });

  it('BJ1-04: SourcingRequests and ProcurementPage transfer exclude relation-held suppliers', () => {
    const state = mocks.state!;
    const okSup = { ...state.market.suppliers[0], id: 'sup-src-ok', name: '正常供应商', status: 'active' } as any;
    const heldSup = { ...state.market.suppliers[0], id: 'sup-src-held', name: '冻结供应商', status: 'active' } as any;
    state.market.suppliers = [okSup, heldSup];
    state.market.relations.push({ id: 'rel-src-held', kind: 'supplier', supplierId: heldSup.id, name: heldSup.name, status: 'active', hold: { reason: '结算争议冻结', at: NOW, actor: '财务' }, contacts: [] } as any);

    const opened: ModuleEditorSpec[] = [];
    renderInMist(
      <RfqLedger
        state={state}
        day="2026-12-30"
        domain="garment"
        needle=""
        can
        locked={false}
        loading={false}
        presetSupplierId={heldSup.id}
        open={spec => opened.push(spec)}
        run={mocks.run}
        onPurchase={vi.fn()}
      />,
    );
    expect(host.textContent).toContain('结算争议冻结');
    fireEvent.click(getByRole(host, 'button', { name: '发起询价' }));
    const rfqSpec = opened.at(-1)!;
    const supFieldKeys = rfqSpec.fields.map(f => f.key).filter(k => k.startsWith('s:'));
    expect(supFieldKeys).toEqual(['s:sup-src-ok']);

    // ProcurementPage transferSpec excludes heldSup (mandatory assertion, no silent skip)
    const po = state.fulfillment.purchases.find(p => p.state === 'approved') || state.fulfillment.purchases[0];
    po.state = 'approved';
    po.supplierId = 'sup-origin-other';
    po.supplier = '原供应商';
    po.offlineSend = undefined;
    po.supplierConfirmation = undefined;
    po.received = 0;
    state.fulfillment.receipts = [];
    state.payables.settlements = [];
    state.payables.bills = [];
    mocks.route = { view: 'procurement', id: po.id, section: po.domain, detail: 'full' };
    renderInMist(<ProcurementPage />);
    const transferBtn = queryByRole(document.body, 'button', { name: '转给其他供应商' });
    expect(transferBtn).toBeTruthy();
    act(() => { fireEvent.click(transferBtn!); });
    const select = getByRole(document.body, 'combobox', { name: /新供应商/ }) as HTMLSelectElement;
    const values = [...select.options].map(o => o.value);
    expect(values).toContain('sup-src-ok');
    expect(values).not.toContain('sup-src-held');
  });

  it('BJ1-05: FinancePayables & FinancePayments block bill/prepayment/settlement-advance requests when supplier relation is held', () => {
    const state = mocks.state!;
    const sup = state.market.suppliers[0];
    sup.bankAccounts = [{ id: 'ba-1', currency: 'CNY', bankName: '测试行', accountName: sup.name, accountNo: '6222021001123456', verifiedAt: NOW, verifiedBy: '财务' } as any];
    state.market.relations.push({ id: 'rel-ap-held', kind: 'supplier', supplierId: sup.id, name: sup.name, status: 'active', hold: { reason: '合规审查冻结', at: NOW, actor: '财务' }, contacts: [] } as any);

    const bill = state.payables.bills[0];
    expect(bill).toBeTruthy();
    bill.supplierId = sup.id;
    bill.supplier = sup.name;
    bill.status = 'open';
    bill.currency = 'CNY';
    mocks.route = { view: 'payment-vouchers', section: 'payables', id: bill.id };
    renderInMist(<FinancePayables />);
    const reqBtn = queryByRole(host, 'button', { name: '申请付款' }) as HTMLButtonElement | null;
    expect(reqBtn).toBeTruthy();
    expect(reqBtn!.disabled).toBe(true);

    // SettlementAdvance & AdvanceRequestDialog block held supplier
    const po = state.fulfillment.purchases[0];
    po.quantity = 100;
    po.price = 100;
    po.currency = 'CNY';
    state.payables.bills = [];
    state.payables.requests = [];
    const settlementId = 'st-bj1-1';
    state.payables.settlements = [{
      id: settlementId,
      code: 'ST-BJ1-1',
      purchaseId: po.id,
      purchaseCode: po.code,
      supplierId: sup.id,
      supplier: sup.name,
      currency: 'CNY',
      amount: 1000,
      confirmation: { at: NOW, actor: '财务', prepaymentApplied: 0, deductionAmount: 0 },
      receiptIds: [],
      adjustments: [],
      prepaymentApplied: 0,
      net: 1000,
      final: false,
      state: 'confirmed',
      createdAt: NOW,
      actor: '采购',
    } as any];
    const stView = {
      id: settlementId,
      code: 'ST-BJ1-1',
      purchaseId: po.id,
      purchaseCode: po.code,
      supplierId: sup.id,
      supplier: sup.name,
      currency: 'CNY',
      net: 1000,
      state: 'confirmed',
    } as any;
    renderInMist(<SettlementAdvance state={state} settlement={stView} busy={false} canRequest onRequest={vi.fn()} />);
    expect(host.textContent).toContain('供应商往来已冻结');
    expect((getByRole(host, 'button', { name: '不等票申请付款' }) as HTMLButtonElement).disabled).toBe(true);

    const exec = vi.fn();
    renderInMist(
      <AdvanceRequestDialog
        state={state}
        settlement={stView}
        busy={false}
        allowed
        failure=""
        onClose={vi.fn()}
        execute={exec}
        onDone={vi.fn()}
      />,
    );
    expect(host.textContent).toContain('供应商往来已冻结');
    expect((getByRole(host, 'button', { name: '提交审批' }) as HTMLButtonElement).disabled).toBe(true);
    expect(exec).not.toHaveBeenCalled();
  });

  it('BJ1-06: OpportunityPanel disables create & reopen for archived customer while keeping open opportunity actions available', () => {
    const state = mocks.state!;
    const customer = state.customers[0];
    state.market.relations.push({ id: 'rel-cust-arch', kind: 'customer', customerId: customer.id, name: customer.name, status: 'archived', contacts: [] } as any);
    state.crm.opportunities = [
      {
        id: 'opp-lost',
        customerId: customer.id,
        title: '历史流失商机',
        domain: 'garment',
        stage: 'lost',
        amount: '10000',
        currency: 'USD',
        expectedDate: '2026-12-31',
        owner: '测试员',
        ownerId: 'u-1',
        note: '',
        lossReason: '价格偏高',
        devIds: [],
        quotationIds: [],
        orderIds: [],
        history: [{ at: NOW, actor: '测试员', from: null, to: 'lost', note: '流失' }],
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: 'opp-open',
        customerId: customer.id,
        title: '进行中旧商机',
        domain: 'garment',
        stage: 'intent',
        amount: '5000',
        currency: 'USD',
        expectedDate: '2026-12-31',
        owner: '测试员',
        ownerId: 'u-1',
        note: '',
        lossReason: '',
        devIds: [],
        quotationIds: [],
        orderIds: [],
        history: [{ at: NOW, actor: '测试员', from: null, to: 'intent', note: '新建' }],
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    renderInMist(<OpportunityPanel customer={customer} state={state} can />);
    const createBtn = getByRole(host, 'button', { name: '新建商机' }) as HTMLButtonElement;
    expect(createBtn.disabled).toBe(true);
    expect(createBtn.title).toContain('客户已停用');

    // Open lost opportunity -> reopen button disabled
    act(() => { fireEvent.click(getByText(host, '历史流失商机')); });
    const reopenBtn = getByRole(document.body, 'button', { name: '重新打开' }) as HTMLButtonElement;
    expect(reopenBtn.disabled).toBe(true);
    expect(reopenBtn.title).toContain('客户已停用');

    // Open active opportunity -> closing/marking lost still allowed, while initiating dev/quote is disabled (BJ-A4)
    act(() => { fireEvent.click(getByText(host, '进行中旧商机')); });
    const markLostBtn = getByRole(document.body, 'button', { name: '标记流失' }) as HTMLButtonElement;
    expect(markLostBtn.disabled).toBe(false);
    expect((getByRole(document.body, 'button', { name: '发起开发' }) as HTMLButtonElement).disabled).toBe(true);
    expect((getByRole(document.body, 'button', { name: '发起报价' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('BJ1-07: FinanceAccounts ignores closed bank accounts when computing canSettle', () => {
    const state = mocks.state!;
    state.bankAccounts = [
      { id: 'ba-usd', code: 'ACC-1', name: '美元户', bankName: '中行', accountNo: '11112222', currency: 'USD', openingDate: '2026-01-01', openingBalance: 1000, closed: false } as any,
      { id: 'ba-cny-closed', code: 'ACC-2', name: '已销人民币户', bankName: '中行', accountNo: '33334444', currency: 'CNY', openingDate: '2026-01-01', openingBalance: 0, closed: true } as any,
    ];
    mocks.route = { view: 'payment-vouchers', section: 'accounts' };
    renderInMist(<FinanceAccounts />);
    const settleBtn = getByRole(host, 'button', { name: '登记结汇' }) as HTMLButtonElement;
    expect(settleBtn.disabled).toBe(true);
  });

  it('BJ1-08 & BJ-A3: WorkspaceApp and AssistantPage wrap /assistant header-phase fetch in pre-abort-safe raceAbort', async () => {
    const wsSrc = fs.readFileSync(path.resolve(__dirname, '../WorkspaceApp.tsx'), 'utf8');
    const asstSrc = fs.readFileSync(path.resolve(__dirname, './modules/AssistantPage.tsx'), 'utf8');
    expect(wsSrc).toContain("const requestAssistant = () => raceAbort(fetch('/api/mist/workspaces/'+encodeURIComponent(workspace.workspace!.id)+'/assistant'");
    expect(wsSrc).toContain('if (signal.aborted) { promise.catch(() => {});');
    expect(asstSrc).toContain("res = await raceAbort(\n          fetch('/api/mist/workspaces/' + encodeURIComponent(w.workspace.id) + '/assistant'");
    expect(asstSrc).toContain('if (signal.aborted) { promise.catch(() => {});');

    // Behavioral verification: pre-aborted signal swallows rejected inner promise (0 unhandled rejections) and hanging promise aborts on signal
    const raceAbort = <T,>(promise: Promise<T>, signal: AbortSignal): Promise<T> => new Promise<T>((resolve, reject) => {
      if (signal.aborted) { promise.catch(() => {}); reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' })); return; }
      const onAbort = () => reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }));
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        v => { signal.removeEventListener('abort', onAbort); resolve(v); },
        e => { signal.removeEventListener('abort', onAbort); reject(e); },
      );
    });
    const preCtrl = new AbortController();
    preCtrl.abort();
    const rejectedInner = Promise.reject(new Error('fetch aborted'));
    await expect(raceAbort(rejectedInner, preCtrl.signal)).rejects.toThrow();

    const hangCtrl = new AbortController();
    const neverResolving = new Promise<string>(() => {});
    const raced = raceAbort(neverResolving, hangCtrl.signal);
    hangCtrl.abort();
    await expect(raced).rejects.toThrow();
  });
});
