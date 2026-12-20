// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByLabelText, getByRole, queryByLabelText } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav } from '../nav';
import { FinanceMultiAllocate } from './FinanceMultiAllocate';

const homeSeam = vi.hoisted(() => ({
  value: null as any,
  session: {
    sessionKey: 'w38-home',
    user: { id: 'owner', displayName: '当前员工' },
    hasPermission: () => true,
    canAccessView: () => true,
  },
}));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => homeSeam.value }));
vi.mock('../runtime/auth', () => {
  const useMistSession = () => homeSeam.session;
  return { useMistSession, useOptionalMistSession: useMistSession };
});
import { HomePage } from './HomePage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;

function setInputValue(control: HTMLInputElement | HTMLSelectElement, value: string) {
  act(() => {
    if (control instanceof HTMLSelectElement) {
      control.value = value;
      control.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(control, value);
    control.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function makeFinanceState(): { state: MistState; ctx: MistContext } {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `w38-ui-${++seq}`,
    now: '2026-12-10T04:00:00Z',
    actorName: '财务',
    actorId: 'finance',
  };
  const state = createMistState(ctx, 'empty');
  state.customers = [
    { id: 'c-a', name: 'Alpha Co', code: 'C-A', country: 'US', city: 'NY', industry: '零售', owner: '顾言', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 100000, since: '2024-01-01' },
    { id: 'c-b', name: 'Beta Ltd', code: 'C-B', country: 'UK', city: 'London', industry: '零售', owner: '顾言', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 100000, since: '2024-01-01' },
  ];
  state.orders = [
    { id: 'ord-a', code: 'SO-A', customerId: 'c-a', customer: 'Alpha Co', currency: 'USD', amount: 200, lines: 1, qty: 2, due: '2026-12-20', progress: 0, state: '', tone: 'neutral', owner: '', img: 'coat', checklist: [], handoffAt: null, createdAt: ctx.now, updatedAt: ctx.now } as any,
    { id: 'ord-b', code: 'SO-B', customerId: 'c-a', customer: 'Alpha Co', currency: 'USD', amount: 200, lines: 1, qty: 2, due: '2026-12-05', progress: 0, state: '', tone: 'neutral', owner: '', img: 'coat', checklist: [], handoffAt: null, createdAt: ctx.now, updatedAt: ctx.now } as any,
    { id: 'ord-cny', code: 'SO-CNY', customerId: 'c-a', customer: 'Alpha Co', currency: 'CNY', amount: 200, lines: 1, qty: 2, due: '2026-12-10', progress: 0, state: '', tone: 'neutral', owner: '', img: 'coat', checklist: [], handoffAt: null, createdAt: ctx.now, updatedAt: ctx.now } as any,
    { id: 'ord-beta', code: 'SO-BETA', customerId: 'c-b', customer: 'Beta Ltd', currency: 'USD', amount: 200, lines: 1, qty: 2, due: '2026-12-12', progress: 0, state: '', tone: 'neutral', owner: '', img: 'coat', checklist: [], handoffAt: null, createdAt: ctx.now, updatedAt: ctx.now } as any,
  ];
  state.orderLines = state.orders.map(o => ({
    id: `line-${o.id}`, orderId: o.id, name: '成衣', style: 'S', img: 'coat' as const, qty: 2, unit: '件', price: 100, made: 0, qc: 0,
  }));
  return { state, ctx };
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('W38-3.2: FinanceMultiAllocate BigInt FX math, funding headroom, and third-party payerBasis', () => {
  it('uses exact BigInt half-up for 72.09 CNY / 7.12 = 10.13 USD and safe inverse full-fill without 1-cent overshoot', async () => {
    const { state, ctx } = makeFinanceState();
    state.receipts = [{
      id: 'rc-fx', code: 'BR-FX', date: '2026-12-10', payer: 'Alpha Co',
      amount: 10.12, remaining: 10.12, currency: 'USD', ref: 'TT-FX', state: 'unmatched',
    }];
    state.invoices = [{
      id: 'inv-cny', code: 'INV-CNY', orderId: 'ord-cny', order: 'SO-CNY', customer: 'Alpha Co',
      due: '2026-12-10', amount: 100, open: 100, currency: 'CNY', financeStatus: 'confirmed',
    }];
    const submitted: MistCommand[] = [];
    const onSubmit = vi.fn((cmd: MistCommand) => {
      submitted.push(cmd);
      return applyMistCommand(state, cmd, ctx);
    });

    act(() => root.render(
      <MistRoot>
        <FinanceMultiAllocate receipt={state.receipts[0]} invoices={state.invoices} state={state} busy={false} onClose={vi.fn()} onSubmit={onSubmit} />
      </MistRoot>,
    ));

    const dlg = getByRole(document.body, 'dialog', { name: /核销到多张发票/ });
    setInputValue(getByLabelText(dlg, 'INV-CNY 核销汇率') as HTMLInputElement, '7.12');
    setInputValue(getByLabelText(dlg, 'INV-CNY 核销金额') as HTMLInputElement, '72.09');
    setInputValue(getByLabelText(dlg, '汇率依据') as HTMLInputElement, '银行水单');

    // 72.09 CNY / 7.12 = 10.13 USD > 10.12 USD -> blocked cleanly before submit!
    await act(async () => getByRole(dlg, 'button', { name: '核销 1 张' }).click());
    expect(dlg.textContent).toContain('合计超过到账未分配余额');
    expect(onSubmit).not.toHaveBeenCalled();

    // Clicking 全额 fills exact BigInt floor(1012 * 7.12) = 72.05 CNY -> passes real server reconciliation!
    await act(async () => getByRole(dlg, 'button', { name: '全额' }).click());
    expect((getByLabelText(dlg, 'INV-CNY 核销金额') as HTMLInputElement).value).toBe('72.05');
    await act(async () => getByRole(dlg, 'button', { name: '核销 1 张' }).click());
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(submitted[0]).toEqual({
      type: 'finance.reconcile',
      payload: {
        receiptId: 'rc-fx',
        lines: [{ invoiceId: 'inv-cny', amount: 72.05, rate: '7.12' }],
        rateBasis: '银行水单',
      },
    });
  });

  it('prevents IEEE-754 half-up drift on 0.14 CNY / 1.12 (= 0.13 USD, not 0.12 USD)', async () => {
    const { state, ctx } = makeFinanceState();
    state.receipts = [{
      id: 'rc-drift', code: 'BR-DRIFT', date: '2026-12-10', payer: 'Alpha Co',
      amount: 0.12, remaining: 0.12, currency: 'USD', ref: 'TT-DRIFT', state: 'unmatched',
    }];
    state.invoices = [{
      id: 'inv-cny', code: 'INV-CNY', orderId: 'ord-cny', order: 'SO-CNY', customer: 'Alpha Co',
      due: '2026-12-10', amount: 10, open: 10, currency: 'CNY', financeStatus: 'confirmed',
    }];
    const onSubmit = vi.fn((cmd: MistCommand) => applyMistCommand(state, cmd, ctx));

    act(() => root.render(
      <MistRoot>
        <FinanceMultiAllocate receipt={state.receipts[0]} invoices={state.invoices} state={state} busy={false} onClose={vi.fn()} onSubmit={onSubmit} />
      </MistRoot>,
    ));

    const dlg = getByRole(document.body, 'dialog', { name: /核销到多张发票/ });
    setInputValue(getByLabelText(dlg, 'INV-CNY 核销汇率') as HTMLInputElement, '1.12');
    setInputValue(getByLabelText(dlg, 'INV-CNY 核销金额') as HTMLInputElement, '0.14');
    setInputValue(getByLabelText(dlg, '汇率依据') as HTMLInputElement, '银行水单');

    // Old IEEE-754 Math.round(14 / 1.12) returned 12 (0.12 USD) and submitted a broken batch; BigInt returns 13 (0.13 USD > 0.12 USD)!
    await act(async () => getByRole(dlg, 'button', { name: '核销 1 张' }).click());
    expect(dlg.textContent).toContain('合计超过到账未分配余额');
    expect(onSubmit).not.toHaveBeenCalled();

    // Row full-fill uses exact BigInt floor(12 * 1.12) = 0.13 CNY -> server accepts with 0 remaining!
    await act(async () => getByRole(dlg, 'button', { name: '全额' }).click());
    expect((getByLabelText(dlg, 'INV-CNY 核销金额') as HTMLInputElement).value).toBe('0.13');
    await act(async () => getByRole(dlg, 'button', { name: '核销 1 张' }).click());
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const after = (onSubmit.mock.results[0].value as { state: MistState }).state;
    expect(after.receipts[0].remaining).toBe(0);
  });

  it('respects orderFundingReconciliationLimit in row full-fill, due-date auto-fill, and submit so Order A deposit is never spent on Order B', async () => {
    const { state, ctx } = makeFinanceState();
    state.receipts = [{
      id: 'rc-fund', code: 'BR-FUND', date: '2026-12-10', payer: 'Alpha Co',
      amount: 100, remaining: 100, currency: 'USD', ref: 'TT-FUND', state: 'unmatched',
    }];
    state.invoices = [
      { id: 'inv-a', code: 'INV-A', orderId: 'ord-a', order: 'SO-A', customer: 'Alpha Co', due: '2026-12-20', amount: 80, open: 80, currency: 'USD', financeStatus: 'confirmed' },
      { id: 'inv-b', code: 'INV-B', orderId: 'ord-b', order: 'SO-B', customer: 'Alpha Co', due: '2026-12-05', amount: 80, open: 80, currency: 'USD', financeStatus: 'confirmed' },
    ];
    // 60 USD earmarked exclusively to Order A -> only 40 USD free for Order B
    state.orderFunding = {
      assignments: [{
        id: 'asg-a', receiptId: 'rc-fund', customerId: 'c-a', orderId: 'ord-a', amount: 60,
        currency: 'USD', note: 'SO-A 专属定金', state: 'active', createdAt: ctx.now, updatedAt: ctx.now, actor: '财务', history: [],
      }],
    };
    const onSubmit = vi.fn((cmd: MistCommand) => applyMistCommand(state, cmd, ctx));

    act(() => root.render(
      <MistRoot>
        <FinanceMultiAllocate receipt={state.receipts[0]} invoices={state.invoices} state={state} busy={false} onClose={vi.fn()} onSubmit={onSubmit} />
      </MistRoot>,
    ));

    const dlg = getByRole(document.body, 'dialog', { name: /核销到多张发票/ });
    // Manual over-fill on Order B (50 > 40 free) is blocked before hitting server
    setInputValue(getByLabelText(dlg, 'INV-B 核销金额') as HTMLInputElement, '50');
    await act(async () => getByRole(dlg, 'button', { name: '核销 1 张' }).click());
    expect(dlg.textContent).toContain('超出该笔到账可分配额度');
    expect(onSubmit).not.toHaveBeenCalled();

    // Clear, then due-date auto-fill: INV-B (earlier due) capped at 40.00, INV-A receives its earmarked 60.00!
    await act(async () => getByRole(dlg, 'button', { name: '清空' }).click());
    await act(async () => getByRole(dlg, 'button', { name: '按到期日顺次填满' }).click());
    expect((getByLabelText(dlg, 'INV-B 核销金额') as HTMLInputElement).value).toBe('40.00');
    expect((getByLabelText(dlg, 'INV-A 核销金额') as HTMLInputElement).value).toBe('60.00');

    await act(async () => getByRole(dlg, 'button', { name: '核销 2 张' }).click());
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const result = onSubmit.mock.results[0].value as { state: MistState };
    expect(result.state.receipts[0].remaining).toBe(0);
    expect(result.state.invoices.find(i => i.id === 'inv-b')!.open).toBe(40);
    expect(result.state.invoices.find(i => i.id === 'inv-a')!.open).toBe(20);
  });

  it('requires and submits payerBasis when any selected invoice has a third-party payer', async () => {
    const { state, ctx } = makeFinanceState();
    state.receipts = [{
      id: 'rc-3p', code: 'BR-3P', date: '2026-12-10', payer: 'Alpha Co',
      amount: 100, remaining: 100, currency: 'USD', ref: 'TT-3P', state: 'unmatched',
    }];
    state.invoices = [
      { id: 'inv-a', code: 'INV-A', orderId: 'ord-a', order: 'SO-A', customer: 'Alpha Co', due: '2026-12-10', amount: 40, open: 40, currency: 'USD', financeStatus: 'confirmed' },
      { id: 'inv-beta', code: 'INV-BETA', orderId: 'ord-beta', order: 'SO-BETA', customer: 'Beta Ltd', due: '2026-12-12', amount: 50, open: 50, currency: 'USD', financeStatus: 'confirmed' },
    ];
    const onSubmit = vi.fn((cmd: MistCommand) => applyMistCommand(state, cmd, ctx));

    act(() => root.render(
      <MistRoot>
        <FinanceMultiAllocate receipt={state.receipts[0]} invoices={state.invoices} state={state} busy={false} onClose={vi.fn()} onSubmit={onSubmit} />
      </MistRoot>,
    ));

    const dlg = getByRole(document.body, 'dialog', { name: /核销到多张发票/ });
    // Same-payer invoice only: no payerBasis input required
    setInputValue(getByLabelText(dlg, 'INV-A 核销金额') as HTMLInputElement, '20');
    expect(queryByLabelText(dlg, '付款方关系依据')).toBeNull();

    // Selecting Beta Ltd invoice surfaces required payerBasis input
    setInputValue(getByLabelText(dlg, 'INV-BETA 核销金额') as HTMLInputElement, '30');
    const basisSelect = getByLabelText(dlg, '付款方关系依据') as HTMLSelectElement;
    expect(basisSelect).toBeTruthy();

    await act(async () => getByRole(dlg, 'button', { name: '核销 2 张' }).click());
    expect(dlg.textContent).toContain('请填写付款方关系依据');
    expect(onSubmit).not.toHaveBeenCalled();

    setInputValue(basisSelect, '母公司代付');
    await act(async () => getByRole(dlg, 'button', { name: '核销 2 张' }).click());
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({
      type: 'finance.reconcile',
      payload: {
        receiptId: 'rc-3p',
        lines: [
          { invoiceId: 'inv-a', amount: 20 },
          { invoiceId: 'inv-beta', amount: 30 },
        ],
        payerBasis: '母公司代付',
      },
    });
    const after = (onSubmit.mock.results[0].value as { state: MistState }).state;
    expect(after.allocations.find(a => a.invoiceId === 'inv-beta')!.payerBasis).toBe('母公司代付');
  });

  it('Wave 64-Fix-C: handles null sameCurrencyCapMinor explicitly instead of masking it as 0', () => {
    const { state } = makeFinanceState();
    state.receipts = [{
      id: 'rc-bad', code: 'BR-BAD', date: '2026-12-10', payer: 'Alpha Co',
      amount: 100, remaining: 100, currency: 'USD', ref: 'TT-BAD', state: 'unmatched',
    }];
    state.invoices = [{
      id: 'inv-bad', code: 'INV-BAD', orderId: 'ord-a', order: 'SO-A', customer: 'Alpha Co',
      due: '2026-12-10', amount: 100, open: 100.001, currency: 'USD', financeStatus: 'confirmed',
    }];
    act(() => root.render(
      <MistRoot>
        <FinanceMultiAllocate receipt={state.receipts[0]} invoices={state.invoices} state={state} busy={false} onClose={vi.fn()} onSubmit={vi.fn()} />
      </MistRoot>,
    ));
    const dlg = getByRole(document.body, 'dialog', { name: /核销到多张发票/ });
    const fullBtn = getByRole(dlg, 'button', { name: '全额' }) as HTMLButtonElement;
    expect(fullBtn.disabled).toBe(true);
    expect(fullBtn.getAttribute('title')).toBe('余额资料无效，请刷新核对');
  });
});

describe('W38-3.4: HomePage receivable KPI integer-cent sum and dialog filter parity', () => {
  it('accumulates open receivables in integer cents without float drift and filters out unconfirmed/rejected/voided invoices in the popup dialog', async () => {
    let seq = 0;
    const ctx: MistContext = { id: () => `hp-${++seq}`, now: '2026-12-10T04:00:00Z', actorName: '当前员工', actorId: 'owner' };
    const state = createMistState(ctx, 'empty');
    state.invoices = [
      { id: 'i1', code: 'INV-OK-1', orderId: 'o1', order: 'SO-1', customer: 'Client A', due: '2026-12-20', amount: 0.1, open: 0.1, currency: 'USD', financeStatus: 'confirmed' },
      { id: 'i2', code: 'INV-OK-2', orderId: 'o2', order: 'SO-2', customer: 'Client B', due: '2026-12-21', amount: 0.2, open: 0.2, currency: 'USD', financeStatus: 'confirmed' },
      { id: 'i-pend', code: 'INV-PENDING', orderId: 'o3', order: 'SO-3', customer: 'Client C', due: '2026-12-22', amount: 500, open: 500, currency: 'USD', financeStatus: 'pending' },
      { id: 'i-rej', code: 'INV-REJECTED', orderId: 'o4', order: 'SO-4', customer: 'Client D', due: '2026-12-23', amount: 600, open: 600, currency: 'USD', financeStatus: 'rejected' },
      { id: 'i-void', code: 'INV-VOID', orderId: 'o5', order: 'SO-5', customer: 'Client E', due: '2026-12-24', amount: 700, open: 700, currency: 'USD', voidedAt: '2026-12-09T00:00:00Z' },
    ];
    homeSeam.value = {
      state,
      workspace: { id: 'ws-w38', name: '测试公司', revision: 0 },
      loading: false, saving: false, pending: null, error: '',
      refresh: vi.fn(), recover: vi.fn(), run: vi.fn(),
    };

    act(() => root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'cockpit' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <HomePage />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    ));

    const receivableCard = host.querySelectorAll<HTMLElement>('.mist-stat')[3];
    expect(receivableCard.querySelector('.mist-stat-v')?.textContent).toBe('0.30USD');
    expect(receivableCard.textContent).toContain('2 张未结发票');

    await act(async () => receivableCard.click());
    const dialog = getByRole(document.body, 'dialog', { name: '应收待核销' });
    expect(dialog.textContent).toContain('INV-OK-1');
    expect(dialog.textContent).toContain('INV-OK-2');
    expect(dialog.textContent).not.toContain('INV-PENDING');
    expect(dialog.textContent).not.toContain('INV-REJECTED');
    expect(dialog.textContent).not.toContain('INV-VOID');
  });

  it('W67-Fix-C: shows clear invalid-rate notice when cross-currency invoice amount is entered without a valid FX rate', () => {
    const receipt = { id: 'rc-fx', code: 'RC-FX', date: '2026-10-12', payer: 'Alpha', amount: 100, remaining: 100, currency: 'USD', ref: 'TT', state: 'unmatched' as const };
    const inv = { id: 'inv-cny', code: 'INV-CNY-FX', orderId: '', order: 'SO-1', customer: 'Alpha', due: '2026-11-01', amount: 700, open: 700, currency: 'CNY' };
    act(() => root.render(
      <MistRoot><ToastProvider>
        <FinanceMultiAllocate receipt={receipt} invoices={[inv]} busy={false} onClose={vi.fn()} onSubmit={vi.fn()} />
      </ToastProvider></MistRoot>,
    ));
    const dlg = getByRole(document.body, 'dialog', { name: /RC-FX/ });
    const amtInput = getByLabelText(dlg, 'INV-CNY-FX 核销金额') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(amtInput, '100');
      amtInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(dlg.textContent).toContain('存在未填或无效汇率');
    expect(dlg.textContent).not.toContain('NaN');
    expect(amtInput.getAttribute('min')).toBe('0.01');
    const rateInput = getByLabelText(dlg, 'INV-CNY-FX 核销汇率') as HTMLInputElement;
    expect(rateInput.getAttribute('min')).toBe('0.000001');
  });
});
