// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByLabelText, getByRole, queryByLabelText } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { applyMistCommand, createMistState, mistBankAccountBalances, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { platformBusinessDate } from '../../../../server/src/shared/mistPlatform';
import { FxDialog, newFxDraft, type FxDraft } from './FinanceBankAccounts';

const store = vi.hoisted(() => ({
  state: null as MistState | null,
  loading: false,
  saving: false,
  pending: null as any,
  run: vi.fn(),
}));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => store }));
vi.mock('../runtime/auth', () => {
  const useMistSession = () => ({
    user: { id: 'finance-1', displayName: '财务' },
    sessionKey: 'fx-test',
    hasPermission: () => true,
    hasRole: () => false,
    canAccessView: () => true,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let ctx: MistContext;
const today = () => platformBusinessDate(new Date().toISOString());

function selectValue(dialog: HTMLElement, label: string, value: string) {
  const el = getByLabelText(dialog, label) as HTMLSelectElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function inputValue(dialog: HTMLElement, label: string, value: string) {
  const el = getByLabelText(dialog, label) as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  let seq = 0;
  ctx = { id: () => `fx-ba-${++seq}`, actorName: '财务', now: new Date().toISOString() };
  let state = createMistState(ctx, 'empty');
  const saveAcc = (name: string, no: string, currency: string, openingBalance: number) => {
    const r = applyMistCommand(state, {
      type: 'finance.account.save',
      payload: { name, bankName: '中国银行', accountNo: no, currency, openingDate: '2026-01-01', openingBalance },
    }, ctx);
    state = r.state;
    return r.result.id as string;
  };
  const usdId = saveAcc('美元基本户', '62220001', 'USD', 5000);
  const cnyId = saveAcc('人民币基本户', '62220002', 'CNY', 50000);
  saveAcc('欧元基本户', '62220003', 'EUR', 3000);
  const closedCnyId = saveAcc('已销人民币户', '62220004', 'CNY', 0);
  state = applyMistCommand(state, {
    type: 'finance.account.close',
    payload: { id: closedCnyId, date: today(), reason: '账户合并' },
  }, ctx).state;
  state = applyMistCommand(state, {
    type: 'finance.importReceipts',
    payload: { accountId: usdId, receipts: [{ date: today(), payer: 'Buyer A', amount: 400, currency: 'USD', ref: 'TT-USD-1' }] },
  }, ctx).state;
  state = applyMistCommand(state, {
    type: 'finance.importReceipts',
    payload: { accountId: cnyId, receipts: [{ date: today(), payer: '国内客户', amount: 1000, currency: 'CNY', ref: 'CNY-DOM-1' }] },
  }, ctx).state;
  state = applyMistCommand(state, {
    type: 'finance.fx.lock',
    payload: { date: today(), bankName: '中国银行', currency: 'USD', amount: 1000, rate: '7.10', localCurrency: 'CNY', settleBy: '2099-12-31', ref: 'LOCK-USD-CNY' },
  }, ctx).state;

  store.state = state;
  store.loading = false;
  store.saving = false;
  store.pending = null;
  store.run = vi.fn(async (command) => {
    const res = applyMistCommand(store.state!, command, ctx);
    store.state = res.state;
    return res;
  });

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
});

function renderDialog(draft: FxDraft, initialLinks?: Record<string, string>, onClose = vi.fn()) {
  act(() =>
    root.render(
      <MistRoot>
        <ToastProvider>
          <FxDialog state={store.state!} draft={draft} initialLinks={initialLinks} onClose={onClose} />
        </ToastProvider>
      </MistRoot>,
    ),
  );
  return { onClose, dialog: getByRole(document.body, 'dialog', { name: '登记结汇' }) };
}

describe('W27 FxDialog CNY purchase & account-switch cleanup', () => {
  it('allows selecting an active CNY selling account to buy USD, clears same-currency toAccountId and mismatched lockId, hides receipt links and updates balances', async () => {
    const state = store.state!;
    const usd = state.bankAccounts!.find(a => a.currency === 'USD' && !a.closed)!;
    const cny = state.bankAccounts!.find(a => a.currency === 'CNY' && !a.closed)!;
    const closedCny = state.bankAccounts!.find(a => a.currency === 'CNY' && a.closed)!;
    const lock = state.fxRecords!.find(r => r.kind === 'lock')!;
    const usdReceipt = state.receipts.find(r => r.ref === 'TT-USD-1')!;

    const draft: FxDraft = {
      ...newFxDraft('settlement', state, lock.id),
      amount: '400.00',
    };
    const { dialog, onClose } = renderDialog(draft, { [usdReceipt.id]: '400.00' });

    // Selling account options include active CNY account but exclude closed accounts
    const fromSelect = getByLabelText(dialog, '卖出账户') as HTMLSelectElement;
    const optionValues = [...fromSelect.options].map(o => o.value);
    expect(optionValues).toContain(cny.id);
    expect(optionValues).not.toContain(closedCny.id);

    // Initially USD -> CNY with lock & receipt link visible
    expect(fromSelect.value).toBe(usd.id);
    expect((getByLabelText(dialog, '入账账户') as HTMLSelectElement).value).toBe(cny.id);
    expect((getByLabelText(dialog, '交割锁汇合同') as HTMLSelectElement).value).toBe(lock.id);
    expect(dialog.textContent).toContain('对应到账');

    // Switch selling account to CNY: same-currency toAccountId, mismatched lockId, receipt links & synced amount must all clear
    selectValue(dialog, '卖出账户', cny.id);
    expect((getByLabelText(dialog, '入账账户') as HTMLSelectElement).value).toBe('');
    expect((getByLabelText(dialog, '交割锁汇合同') as HTMLSelectElement).value).toBe('');
    expect((getByLabelText(dialog, '卖出原币金额') as HTMLInputElement).value).toBe('');
    expect(dialog.textContent).not.toContain('对应到账');
    expect(queryByLabelText(dialog, /分配金额/)).toBeNull();

    // Select USD receiving account and execute CNY -> USD purchase
    selectValue(dialog, '入账账户', usd.id);
    inputValue(dialog, '银行水单号', 'FX-BUY-USD-01');
    inputValue(dialog, '卖出原币金额', '7100');
    inputValue(dialog, '入账本币金额', '1000');
    await act(async () => getByRole(dialog, 'button', { name: '保存结汇' }).click());

    expect(store.run).toHaveBeenCalledTimes(1);
    const cmd = store.run.mock.calls[0][0];
    expect(cmd).toEqual({
      type: 'finance.fx.settle',
      payload: expect.objectContaining({
        fromAccountId: cny.id,
        toAccountId: usd.id,
        amount: 7100,
        localAmount: 1000,
        ref: 'FX-BUY-USD-01',
      }),
    });
    expect(cmd.payload.lockId).toBeUndefined();
    expect(cmd.payload.receipts).toBeUndefined();
    expect(onClose).toHaveBeenCalledTimes(1);

    const balances = mistBankAccountBalances(store.state!).accounts;
    // CNY: 50000 opening + 1000 receipt - 7100 sold = 43900
    expect(balances.find(x => x.account.id === cny.id)!.balance).toBe(43900);
    // USD: 5000 opening + 400 receipt + 1000 bought = 6400
    expect(balances.find(x => x.account.id === usd.id)!.balance).toBe(6400);
  });

  it('clears mismatched lockId when switching toAccountId to a different currency', async () => {
    const state = store.state!;
    const eur = state.bankAccounts!.find(a => a.currency === 'EUR' && !a.closed)!;
    const lock = state.fxRecords!.find(r => r.kind === 'lock')!;
    const draft = newFxDraft('settlement', state, lock.id);
    const { dialog } = renderDialog(draft);

    expect((getByLabelText(dialog, '交割锁汇合同') as HTMLSelectElement).value).toBe(lock.id);
    selectValue(dialog, '入账账户', eur.id);
    expect((getByLabelText(dialog, '交割锁汇合同') as HTMLSelectElement).value).toBe('');

    inputValue(dialog, '银行水单号', 'FX-USD-EUR-01');
    inputValue(dialog, '卖出原币金额', '100');
    inputValue(dialog, '入账本币金额', '92');
    await act(async () => getByRole(dialog, 'button', { name: '保存结汇' }).click());
    expect(store.run).toHaveBeenCalledTimes(1);
    expect(store.run.mock.calls[0][0].payload.lockId).toBeUndefined();
  });

  it('hides receipt links and strips initialLinks when opened directly with a CNY selling account', async () => {
    const state = store.state!;
    const cny = state.bankAccounts!.find(a => a.currency === 'CNY' && !a.closed)!;
    const usd = state.bankAccounts!.find(a => a.currency === 'USD' && !a.closed)!;
    const cnyReceipt = state.receipts.find(r => r.ref === 'CNY-DOM-1')!;
    const draft: FxDraft = {
      ...newFxDraft('settlement', state),
      fromAccountId: cny.id,
      toAccountId: usd.id,
      lockId: '',
    };
    const { dialog } = renderDialog(draft, { [cnyReceipt.id]: '500.00' });
    expect(dialog.textContent).not.toContain('对应到账');
    expect(queryByLabelText(dialog, /分配金额/)).toBeNull();

    inputValue(dialog, '银行水单号', 'FX-BUY-DIRECT-01');
    inputValue(dialog, '卖出原币金额', '710');
    inputValue(dialog, '入账本币金额', '100');
    await act(async () => getByRole(dialog, 'button', { name: '保存结汇' }).click());
    expect(store.run).toHaveBeenCalledTimes(1);
    expect(store.run.mock.calls[0][0].payload.receipts).toBeUndefined();
  });
});
