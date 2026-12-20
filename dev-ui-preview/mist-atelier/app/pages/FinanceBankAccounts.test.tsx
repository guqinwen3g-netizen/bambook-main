// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllByRole, getByLabelText, getByRole, queryByLabelText, queryByRole, within } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { applyMistCommand, createMistState, mistBankAccountBalances, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { platformBusinessDate } from '../../../../server/src/shared/mistPlatform';
import { fxPrevMonth } from '../../../../server/src/shared/mistFxRates';
import { AccountAssignDialog, AccountStatusCell, BankAccountDialog, FxDialog, FxPeriodRatesCard, FxRevaluationCard, PeriodCloseCard, accountLabel, editAccountDraft, newAccountDraft, newFxDraft, useBankAccountCommand, type FxDraft } from './FinanceBankAccounts';

const store = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: undefined as { id: string; revision?: number } | undefined,
  loading: false,
  saving: false,
  pending: null as any,
  run: vi.fn(),
  marketQuotes: null as any,
}));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => store }));
vi.mock('../runtime/marketQuotes', () => ({ useMarketQuotes: () => store.marketQuotes }));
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
  store.workspace = undefined;
  store.loading = false;
  store.saving = false;
  store.pending = null;
  store.marketQuotes = null;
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
  setInterfaceLanguage('zh-CN');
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
    expect((getByLabelText(dialog, '卖出金额') as HTMLInputElement).value).toBe('');
    expect(dialog.textContent).toContain('卖出账户（人民币）');
    expect(dialog.textContent).toContain('入账账户（外币）');
    expect(dialog.textContent).not.toContain('入账本币');
    expect(dialog.textContent).not.toContain('对应到账');
    expect(queryByLabelText(dialog, /分配金额/)).toBeNull();

    // Select USD receiving account and execute CNY -> USD purchase
    selectValue(dialog, '入账账户', usd.id);
    expect(dialog.textContent).toContain('卖出金额（CNY）');
    expect(dialog.textContent).toContain('入账金额（USD）');
    inputValue(dialog, '银行水单号', 'FX-BUY-USD-01');
    inputValue(dialog, '卖出金额', '7100');
    inputValue(dialog, '入账金额', '1000');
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
    inputValue(dialog, '入账金额', '92');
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
    inputValue(dialog, '卖出金额', '710');
    inputValue(dialog, '入账金额', '100');
    await act(async () => getByRole(dialog, 'button', { name: '保存结汇' }).click());
    expect(store.run).toHaveBeenCalledTimes(1);
    expect(store.run.mock.calls[0][0].payload.receipts).toBeUndefined();
  });
});

describe('W28 BankAccountDialog & FxDialog locking, useUnsavedGuard & EN i18n', () => {
  it('disables currency, openingDate and openingBalance with clear banners when used or openingLocked', () => {
    const usd = store.state!.bankAccounts!.find(a => a.currency === 'USD' && !a.closed)!;
    act(() =>
      root.render(
        <MistRoot>
          <ToastProvider>
            <BankAccountDialog draft={editAccountDraft(usd)} used={false} openingLocked onClose={vi.fn()} />
          </ToastProvider>
        </MistRoot>,
      ),
    );
    let dialog = getByRole(document.body, 'dialog', { name: '编辑银行账户' });
    expect(dialog.textContent).toContain('期初月份已结账');
    expect((getByLabelText(dialog, '币种') as HTMLInputElement).disabled).toBe(true);
    expect((getByLabelText(dialog, '期初日期') as HTMLInputElement).disabled).toBe(true);
    expect((getByLabelText(dialog, '期初余额') as HTMLInputElement).disabled).toBe(true);
    expect((getByLabelText(dialog, '账户名称') as HTMLInputElement).disabled).toBe(false);

    act(() =>
      root.render(
        <MistRoot>
          <ToastProvider>
            <BankAccountDialog draft={editAccountDraft(usd)} used openingLocked={false} onClose={vi.fn()} />
          </ToastProvider>
        </MistRoot>,
      ),
    );
    dialog = getByRole(document.body, 'dialog', { name: '编辑银行账户' });
    expect(dialog.textContent).toContain('已有流水或结汇记入');
    expect((getByLabelText(dialog, '币种') as HTMLInputElement).disabled).toBe(true);
    expect((getByLabelText(dialog, '期初日期') as HTMLInputElement).disabled).toBe(true);
    expect((getByLabelText(dialog, '期初余额') as HTMLInputElement).disabled).toBe(true);
  });

  it('guards BankAccountDialog with useUnsavedGuard (clean exit, revert-to-clean, dirty block, failure restore, success release)', async () => {
    let navAttempt: ((fn: () => void) => void) | undefined;
    const onClose = vi.fn();
    let setOpen!: React.Dispatch<React.SetStateAction<boolean>>;
    function Guarded() {
      const nav = usePageNavigationController();
      navAttempt = nav.attempt;
      const [open, _setOpen] = React.useState(true);
      setOpen = _setOpen;
      return (
        <MistRoot>
          <ToastProvider>
            <PageNavigationGuardContext.Provider value={nav.register}>
              {open && <BankAccountDialog draft={newAccountDraft()} used={false} onClose={() => { onClose(); _setOpen(false); }} />}
            </PageNavigationGuardContext.Provider>
          </ToastProvider>
        </MistRoot>
      );
    }
    act(() => root.render(<Guarded />));

    // 干净态退出不误弹
    let dialog = getByRole(document.body, 'dialog', { name: '新增银行账户' });
    const cleanUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);
    await act(async () => within(dialog).getByRole('button', { name: '取消' }).click());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 重开 -> 改脏后还原回原值 -> 恢复干净态不误弹
    act(() => setOpen(true));
    dialog = getByRole(document.body, 'dialog', { name: '新增银行账户' });
    inputValue(dialog, '账户名称', '临时账户');
    inputValue(dialog, '账户名称', '');
    await act(async () => within(dialog).getByRole('button', { name: '取消' }).click());
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 改脏 -> 拦截 beforeunload / 站内导航 / Escape / 取消；失败 restore()，成功 release()
    act(() => setOpen(true));
    dialog = getByRole(document.body, 'dialog', { name: '新增银行账户' });
    inputValue(dialog, '账户名称', '新港元户');
    selectValue(dialog, '开户行', '中国银行');
    inputValue(dialog, '银行账号', '62229999');
    selectValue(dialog, '币种', 'HKD');
    inputValue(dialog, '期初余额', '100');

    const dirtyUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);
    const blockedNav = vi.fn();
    await act(async () => navAttempt!(blockedNav));
    expect(blockedNav).not.toHaveBeenCalled();
    let confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => within(confirm).getByRole('button', { name: '继续编辑' }).click());

    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => within(confirm).getByRole('button', { name: '继续编辑' }).click());

    store.run.mockRejectedValueOnce(new Error('账号已存在'));
    await act(async () => within(dialog).getByRole('button', { name: '保存账户' }).click());
    expect(dialog.textContent).toContain('账号已存在');
    const failUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(failUnload);
    expect(failUnload.defaultPrevented).toBe(true);

    await act(async () => within(dialog).getByRole('button', { name: '保存账户' }).click());
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
    const afterUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(afterUnload);
    expect(afterUnload.defaultPrevented).toBe(false);
  });

  it('guards FxDialog with useUnsavedGuard across clean exit, link-clear revert, dirty block, failure restore, and success release', async () => {
    let navAttempt: ((fn: () => void) => void) | undefined;
    const onClose = vi.fn();
    let setOpen!: React.Dispatch<React.SetStateAction<boolean>>;
    const draft = newFxDraft('settlement', store.state!);
    function Guarded() {
      const nav = usePageNavigationController();
      navAttempt = nav.attempt;
      const [open, _setOpen] = React.useState(true);
      setOpen = _setOpen;
      return (
        <MistRoot>
          <ToastProvider>
            <PageNavigationGuardContext.Provider value={nav.register}>
              {open && <FxDialog state={store.state!} draft={draft} onClose={() => { onClose(); _setOpen(false); }} />}
            </PageNavigationGuardContext.Provider>
          </ToastProvider>
        </MistRoot>
      );
    }
    act(() => root.render(<Guarded />));

    // 干净态直接退出
    let dialog = getByRole(document.body, 'dialog', { name: '登记结汇' });
    const cleanUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);
    await act(async () => within(dialog).getByRole('button', { name: '取消' }).click());
    expect(onClose).toHaveBeenCalledTimes(1);

    // 填写到账分配金额后再清空 -> 还原干净态不误弹
    act(() => setOpen(true));
    dialog = getByRole(document.body, 'dialog', { name: '登记结汇' });
    const linkInput = getByLabelText(dialog, /分配金额/) as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(linkInput, '100');
      linkInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(linkInput, '');
      linkInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => within(dialog).getByRole('button', { name: '取消' }).click());
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 改脏 -> 拦截 beforeunload / 站内导航 / Escape；失败 restore()；成功 release()
    act(() => setOpen(true));
    dialog = getByRole(document.body, 'dialog', { name: '登记结汇' });
    inputValue(dialog, '银行水单号', 'FX-GUARD-01');
    inputValue(dialog, '卖出原币金额', '100');
    inputValue(dialog, '入账本币金额', '710');

    const dirtyUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);
    const blockedNav = vi.fn();
    await act(async () => navAttempt!(blockedNav));
    expect(blockedNav).not.toHaveBeenCalled();
    let confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => within(confirm).getByRole('button', { name: '继续编辑' }).click());

    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => within(confirm).getByRole('button', { name: '继续编辑' }).click());

    store.run.mockRejectedValueOnce(new Error('水单号重复'));
    await act(async () => within(dialog).getByRole('button', { name: '保存结汇' }).click());
    expect(dialog.textContent).toContain('水单号重复');
    const failUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(failUnload);
    expect(failUnload.defaultPrevented).toBe(true);

    await act(async () => within(dialog).getByRole('button', { name: '保存结汇' }).click());
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  });

  it('translates accountLabel tail suffix and FX_REVAL_KIND_LABEL in en-US mode without bare Chinese chrome', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    const usd = store.state!.bankAccounts!.find(a => a.currency === 'USD' && !a.closed)!;
    const label = accountLabel(usd);
    expect(label).not.toContain('尾号');
    expect(label).toContain('0001');

    (store.state as any).fxPeriodRates = [
      { id: 'r1', currency: 'USD', month: '2026-01', rate: '7.500000', source: '中国人民银行中间价', actor: 'Finance', createdAt: '2026-01-31T00:00:00Z' },
    ];
    store.marketQuotes = {
      fx: [
        { currency: 'USD', settlementBuy: 7.1, publishedAt: '2026-01-31T02:00:00Z', source: 'BOC' },
      ],
    };
    act(() =>
      root.render(
        <MistRoot>
          <ToastProvider>
            <FxPeriodRatesCard />
            <FxRevaluationCard />
          </ToastProvider>
        </MistRoot>,
      ),
    );
    expect(host.textContent).not.toContain('外币银行存款');
    expect(host.textContent).not.toContain('外币应收');
    expect(host.textContent).toContain('PBOC central parity');
    expect(host.textContent).toContain('recorded rate higher by');
    expect(host.textContent).not.toContain('中国人民银行中间价');
    expect(host.textContent).not.toContain('偏高');
    expect(host.textContent).not.toContain('recorded rate 高');
    expect(host.textContent).not.toContain('recorded rate 低');
  });

  it('W105: paginates RevalLinesTable preview at 20 rows and clamps 22->20->21 to 1/2 without changing month', () => {
    const curMonth = today().slice(0, 7);
    const prevMonth = fxPrevMonth(curMonth);
    const makeAcct = (i: number) => ({
      id: `ba-reval-${i}`,
      code: `BA-${String(i).padStart(3, '0')}`,
      name: `美元户-${String(i).padStart(3, '0')}`,
      bankName: 'BOC',
      accountNo: `62220000${String(i).padStart(4, '0')}`,
      currency: 'USD',
      openingDate: '2025-01-01',
      openingBalance: 1000,
    });
    const baseState = store.state!;
    const accts = Array.from({ length: 22 }, (_, i) => makeAcct(i + 1));
    const fxRates = [
      { id: 'fx-prev', currency: 'USD', month: fxPrevMonth(prevMonth), rate: '7.100000', source: '中国人民银行中间价', actor: '财务', createdAt: '2026-01-01T00:00:00Z' },
      { id: 'fx-cur', currency: 'USD', month: prevMonth, rate: '7.200000', source: '中国人民银行中间价', actor: '财务', createdAt: '2026-01-01T00:00:00Z' },
    ];
    store.state = {
      ...baseState,
      bankAccounts: accts as any,
      invoices: [],
      receipts: [],
      fxRecords: [],
      fxPeriodRates: fxRates as any,
      payables: { ...baseState.payables!, bills: [], payments: [] },
    };
    const renderCard = () =>
      act(() =>
        root.render(
          <MistRoot>
            <ToastProvider>
              <FxRevaluationCard />
            </ToastProvider>
          </MistRoot>,
        ),
      );
    renderCard();
    const revalTable = () => getByRole(host, 'table', { name: `${prevMonth} 期末调汇预览` });
    expect(getAllByRole(revalTable(), 'row').slice(1)).toHaveLength(20);
    expect(revalTable().textContent).toContain('1 / 2');

    // Go to 2/2 (2 rows)
    act(() => { getByRole(revalTable(), 'button', { name: '下一页' }).click(); });
    expect(getAllByRole(revalTable(), 'row').slice(1)).toHaveLength(2);
    expect(revalTable().textContent).toContain('2 / 2');

    // Without changing month: shrink 22 -> 20 (clamps to 1, hides pagination), grow back to 21 (stays on 1/2)
    store.state = { ...store.state!, bankAccounts: accts.slice(0, 20) as any };
    renderCard();
    expect(queryByRole(revalTable(), 'button', { name: '下一页' })).toBeNull();
    store.state = { ...store.state!, bankAccounts: accts.slice(0, 21) as any };
    renderCard();
    expect(getAllByRole(revalTable(), 'row').slice(1)).toHaveLength(20);
    expect(revalTable().textContent).toContain('1 / 2');

    // Month switch reset check: add 22 accounts + 20 invoices in prevMonth (42 lines -> 3 pages) vs 22 lines in twoMonthsAgo (2 pages)
    const twoMonthsAgo = fxPrevMonth(prevMonth);
    const threeMonthsAgo = fxPrevMonth(twoMonthsAgo);
    const prevMonthInvoices = Array.from({ length: 20 }, (_, i) => ({
      id: `inv-rv-${i + 1}`,
      code: `INV-RV-${String(i + 1).padStart(3, '0')}`,
      customerId: 'c-rv',
      customer: 'RV客户',
      currency: 'USD',
      amount: 500,
      open: 500,
      issuedAt: `${prevMonth}-15T00:00:00Z`,
      due: `${prevMonth}-28`,
    }));
    const makePostedReval = (id: string, m: string, count: number) => ({
      id,
      code: `RV-${id.toUpperCase()}`,
      month: m,
      monthEnd: `${m}-28`,
      unrealized: count * 10,
      realized: 0,
      total: count * 10,
      currencies: [],
      lines: Array.from({ length: count }, (_, i) => ({
        kind: 'bank',
        refId: `${id}-l-${i + 1}`,
        ref: `${id}-行-${String(i + 1).padStart(3, '0')}`,
        currency: 'USD',
        amount: 1000,
        bookRate: '7.100000',
        closingRate: '7.200000',
        bookCny: 7100,
        closingCny: 7200,
        diff: 100,
      })),
      note: '',
      actor: '财务',
      createdAt: `${m}-28T00:00:00Z`,
    });
    store.state = {
      ...store.state!,
      bankAccounts: accts as any,
      invoices: prevMonthInvoices as any,
      fxPeriodRates: [
        { id: 'fx-3', currency: 'USD', month: threeMonthsAgo, rate: '7.000000', source: '中国人民银行中间价', actor: '财务', createdAt: '2026-01-01T00:00:00Z' },
        { id: 'fx-2', currency: 'USD', month: twoMonthsAgo, rate: '7.100000', source: '中国人民银行中间价', actor: '财务', createdAt: '2026-01-01T00:00:00Z' },
        { id: 'fx-1', currency: 'USD', month: prevMonth, rate: '7.200000', source: '中国人民银行中间价', actor: '财务', createdAt: '2026-01-01T00:00:00Z' },
      ] as any,
      fxRevaluations: [
        makePostedReval('rev-a', prevMonth, 25),
        makePostedReval('rev-b', twoMonthsAgo, 22),
      ] as any,
    };
    renderCard();
    expect(revalTable().textContent).toContain('1 / 3');
    act(() => { getByRole(revalTable(), 'button', { name: '下一页' }).click(); });
    act(() => { getByRole(revalTable(), 'button', { name: '下一页' }).click(); });
    expect(revalTable().textContent).toContain('3 / 3');
    const monthSelect = getByLabelText(host, '调汇月份') as HTMLSelectElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(monthSelect, twoMonthsAgo);
      monthSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const twoMonthTable = () => getByRole(host, 'table', { name: `${twoMonthsAgo} 期末调汇预览` });
    expect(getAllByRole(twoMonthTable(), 'row').slice(1)).toHaveLength(20);
    expect(twoMonthTable().textContent).toContain('1 / 2');

    // Posted revaluation detail <Dialog> RevalLinesTable pagination + reset on switching detail.id
    const historyTable = getByRole(host, 'table', { name: '已登记期末调汇' });
    act(() => { getAllByRole(historyTable, 'row')[1].click(); });
    const dialogTable = () => getByRole(getByRole(document.body, 'dialog', { name: /RV-REV-A/ }), 'table', { name: '期末调汇明细' });
    expect(getAllByRole(dialogTable(), 'row').slice(1)).toHaveLength(20);
    expect(dialogTable().textContent).toContain('1 / 2');
    act(() => { getByRole(dialogTable(), 'button', { name: '下一页' }).click(); });
    expect(getAllByRole(dialogTable(), 'row').slice(1)).toHaveLength(5);
    expect(dialogTable().textContent).toContain('2 / 2');
    act(() => { getByRole(getByRole(document.body, 'dialog', { name: /RV-REV-A/ }), 'button', { name: /关闭|Close/ }).click(); });
    act(() => { getAllByRole(historyTable, 'row')[2].click(); });
    const dialogTableB = () => getByRole(getByRole(document.body, 'dialog', { name: /RV-REV-B/ }), 'table', { name: '期末调汇明细' });
    expect(getAllByRole(dialogTableB(), 'row').slice(1)).toHaveLength(20);
    expect(dialogTableB().textContent).toContain('1 / 2');
  });

  it('W107: paginates FxPeriodRatesCard and FxRevaluationCard history at 20 rows, preserves page on detail open, and clamps 22->20->21 to 1/2', () => {
    const baseState = store.state!;
    const makeRate = (i: number) => ({
      id: `rate-${String(i).padStart(3, '0')}`,
      currency: `C${String(i).padStart(2, '0')}`,
      month: '2026-01',
      rate: '7.100000',
      source: '中国人民银行中间价',
      actor: '财务',
      createdAt: '2026-01-31T00:00:00Z',
    });
    const makeReval = (i: number) => ({
      id: `rv-${String(i).padStart(3, '0')}`,
      code: `RV-${String(i).padStart(3, '0')}`,
      month: `2025-${String(((i - 1) % 12) + 1).padStart(2, '0')}`,
      monthEnd: '2025-12-31',
      unrealized: i * 10,
      realized: 0,
      total: i * 10,
      currencies: [],
      lines: [],
      note: '',
      actor: '财务',
      createdAt: '2025-12-31T00:00:00Z',
    });
    const rates42 = Array.from({ length: 42 }, (_, i) => makeRate(i + 1));
    const revals25 = Array.from({ length: 25 }, (_, i) => makeReval(i + 1));
    store.state = { ...baseState, fxPeriodRates: rates42 as any, fxRevaluations: revals25 as any };

    const renderBoth = () =>
      act(() =>
        root.render(
          <MistRoot>
            <ToastProvider>
              <FxPeriodRatesCard />
              <FxRevaluationCard />
            </ToastProvider>
          </MistRoot>,
        ),
      );
    renderBoth();

    // FxPeriodRatesCard: 42 -> 1/3 -> 3/3 (2 rows) -> clamp 22->20->21 to 1/2
    const rateTable = () => getByRole(host, 'table', { name: '月末汇率' });
    expect(getAllByRole(rateTable(), 'row').slice(1)).toHaveLength(20);
    expect(rateTable().textContent).toContain('1 / 3');
    expect(host.textContent).toContain('月末汇率 · 42');
    act(() => { getByRole(rateTable(), 'button', { name: '下一页' }).click(); });
    act(() => { getByRole(rateTable(), 'button', { name: '下一页' }).click(); });
    expect(getAllByRole(rateTable(), 'row').slice(1)).toHaveLength(2);
    expect(rateTable().textContent).toContain('3 / 3');

    store.state = { ...store.state!, fxPeriodRates: rates42.slice(0, 22) as any };
    renderBoth();
    expect(getAllByRole(rateTable(), 'row').slice(1)).toHaveLength(2);
    expect(rateTable().textContent).toContain('2 / 2');
    store.state = { ...store.state!, fxPeriodRates: rates42.slice(0, 20) as any };
    renderBoth();
    expect(queryByRole(rateTable(), 'button', { name: '下一页' })).toBeNull();
    store.state = { ...store.state!, fxPeriodRates: rates42.slice(0, 21) as any };
    renderBoth();
    expect(getAllByRole(rateTable(), 'row').slice(1)).toHaveLength(20);
    expect(rateTable().textContent).toContain('1 / 2');

    // FxRevaluationCard history: 25 -> 1/2 -> 2/2 (5 rows), row click opens detail without resetting page, clamp 22->20->21 to 1/2
    const histTable = () => getByRole(host, 'table', { name: '已登记期末调汇' });
    expect(getAllByRole(histTable(), 'row').slice(1)).toHaveLength(20);
    expect(histTable().textContent).toContain('1 / 2');
    act(() => { getByRole(histTable(), 'button', { name: '下一页' }).click(); });
    expect(getAllByRole(histTable(), 'row').slice(1)).toHaveLength(5);
    expect(histTable().textContent).toContain('2 / 2');

    // Open detail dialog from page 2 -> history stays on 2/2
    act(() => { getAllByRole(histTable(), 'row')[1].click(); });
    const detailDialog = getByRole(document.body, 'dialog', { name: /期末调汇明细/ });
    expect(histTable().textContent).toContain('2 / 2');
    act(() => { within(detailDialog).getByRole('button', { name: /关闭|Close/ }).click(); });

    // Changing preview month dropdown must not reset history table page
    const monthSelect = getByLabelText(host, '调汇月份') as HTMLSelectElement;
    selectValue(host, '调汇月份', monthSelect.options[2].value);
    expect(histTable().textContent).toContain('2 / 2');

    // Clamp 25 -> 20 -> 21 to 1/2
    store.state = { ...store.state!, fxRevaluations: revals25.slice(0, 20) as any };
    renderBoth();
    expect(queryByRole(histTable(), 'button', { name: '下一页' })).toBeNull();
    store.state = { ...store.state!, fxRevaluations: revals25.slice(0, 21) as any };
    renderBoth();
    expect(getAllByRole(histTable(), 'row').slice(1)).toHaveLength(20);
    expect(histTable().textContent).toContain('1 / 2');
  });

  it('W145: captures opened expectedRevision across background bumps, retains on failure, advances monotonically, honours consumedRevisionRef, and resets on A->B->A scope switch', async () => {
    const setField = (dialog: HTMLElement, label: string, value: string) => {
      const node = getByLabelText(dialog, label);
      const el = (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement)
        ? node
        : (node.querySelector('input, textarea, select') as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement);
      const proto = el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : el instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
      act(() => {
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
        el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
      });
    };
    const renderCards = () =>
      act(() =>
        root.render(
          <MistRoot>
            <ToastProvider>
              <FxPeriodRatesCard />
              <PeriodCloseCard />
              <AccountStatusCell account={store.state!.bankAccounts![0]} balance={0} />
            </ToastProvider>
          </MistRoot>,
        ),
      );

    // 1) FxPeriodRatesCard: 0 boundary + background bump + failure retains 0 + monotonic advance from receipt.revision
    store.workspace = { id: 'ws-a', revision: 0 };
    store.state = {
      ...store.state!,
      fxPeriodRates: [{ id: 'fxr-1', month: '2026-09', currency: 'USD', rate: '7.1000', source: '中国人民银行中间价', actor: '财务', createdAt: '2026-10-01T00:00:00Z' } as any],
    };
    renderCards();
    await act(async () => { getByRole(host, 'button', { name: '登记月末汇率' }).click(); });
    let dialog = getByRole(document.body, 'dialog', { name: '登记月末汇率' });
    setField(dialog, '汇率（1 单位外币兑人民币）', '7.2000');
    setField(dialog, '依据', '中国人民银行中间价');

    // Background advances revision to 3 while dialog stays open
    store.workspace = { id: 'ws-a', revision: 3 };
    renderCards();

    // First attempt fails -> dialog stays open and retry still sends expectedRevision: 0
    store.run.mockRejectedValueOnce(new Error('版本冲突'));
    await act(async () => { within(dialog).getByRole('button', { name: '登记' }).click(); });
    expect(store.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'fxrate.period.save' }),
      { expectedRevision: 0 },
    );

    // Retry succeeds with receipt.revision: 5 while prop regresses to 1 -> next open sends 5 (no rollback)
    store.run.mockResolvedValueOnce({ revision: 5 });
    await act(async () => { within(dialog).getByRole('button', { name: '登记' }).click(); });
    expect(store.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'fxrate.period.save' }),
      { expectedRevision: 0 },
    );

    store.workspace = { id: 'ws-a', revision: 1 };
    renderCards();
    await act(async () => { getByRole(host, 'button', { name: '作废此条' }).click(); });
    dialog = getByRole(document.body, 'dialog', { name: /作废 2026-09 USD 月末汇率/ });
    setField(dialog, '作废原因', '重登');

    // Success without receipt.revision -> consumedRevisionRef = 5
    store.run.mockResolvedValueOnce({});
    await act(async () => { within(dialog).getByRole('button', { name: '作废此条' }).click(); });
    expect(store.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'fxrate.period.void', payload: expect.objectContaining({ id: 'fxr-1' }) }),
      { expectedRevision: 5 },
    );

    // While prop stays <= 5 (e.g. 5), next open omits expectedRevision (single-arg call)
    // Return {} so consumedRevisionRef stays 5 (proving prop 7 > 5 clears it below!)
    store.workspace = { id: 'ws-a', revision: 5 };
    renderCards();
    await act(async () => { getByRole(host, 'button', { name: '登记月末汇率' }).click(); });
    dialog = getByRole(document.body, 'dialog', { name: '登记月末汇率' });
    setField(dialog, '汇率（1 单位外币兑人民币）', '7.2500');
    setField(dialog, '依据', '中国人民银行中间价');
    store.run.mockResolvedValueOnce({});
    await act(async () => { within(dialog).getByRole('button', { name: '登记' }).click(); });
    expect(store.run.mock.calls.at(-1)).toHaveLength(1);

    // Strictly greater prop revision (7 > 5) clears consumedRevisionRef on the SAME FxPeriodRatesCard instance
    store.workspace = { id: 'ws-a', revision: 7 };
    renderCards();
    await act(async () => { getByRole(host, 'button', { name: '登记月末汇率' }).click(); });
    dialog = getByRole(document.body, 'dialog', { name: '登记月末汇率' });
    setField(dialog, '汇率（1 单位外币兑人民币）', '7.2800');
    setField(dialog, '依据', '中国人民银行中间价');
    store.run.mockResolvedValueOnce({ revision: 8 });
    await act(async () => { within(dialog).getByRole('button', { name: '登记' }).click(); });
    expect(store.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'fxrate.period.save' }),
      { expectedRevision: 7 },
    );

    // AccountStatusCell (separate card instance) captures live store.workspace.revision (7)
    await act(async () => { getByRole(host, 'button', { name: '销户' }).click(); });
    dialog = getByRole(document.body, 'dialog', { name: /销户/ });
    setField(dialog, '销户依据', '回执-1');
    store.run.mockResolvedValueOnce({ revision: 9 });
    await act(async () => { within(dialog).getByRole('button', { name: '销户' }).click(); });
    expect(store.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'finance.account.close' }),
      { expectedRevision: 7 },
    );

    // 2) Scope switch A -> B closes open dialog cleanly and resets revision lock
    await act(async () => { getByRole(host, 'button', { name: '登记月末汇率' }).click(); });
    expect(queryByRole(document.body, 'dialog', { name: '登记月末汇率' })).not.toBeNull();
    store.workspace = { id: 'ws-b', revision: 2 };
    renderCards();
    expect(queryByRole(document.body, 'dialog', { name: '登记月末汇率' })).toBeNull();

    // Switch back B -> A with revision 0 -> sends { expectedRevision: 0 } cleanly
    store.workspace = { id: 'ws-a', revision: 0 };
    renderCards();
    await act(async () => { getByRole(host, 'button', { name: '登记月末汇率' }).click(); });
    dialog = getByRole(document.body, 'dialog', { name: '登记月末汇率' });
    setField(dialog, '汇率（1 单位外币兑人民币）', '7.3000');
    setField(dialog, '依据', '中国人民银行中间价');
    store.run.mockResolvedValueOnce({ revision: 1 });
    await act(async () => { within(dialog).getByRole('button', { name: '登记' }).click(); });
    expect(store.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'fxrate.period.save' }),
      { expectedRevision: 0 },
    );

    // 3) BankAccountDialog (useBankAccountCommand): captures opened 0 across background bump, retains on fail, closes on scope switch
    const onClose = vi.fn();
    store.workspace = { id: 'ws-a', revision: 0 };
    const renderBankDialog = () =>
      act(() =>
        root.render(
          <MistRoot>
            <ToastProvider>
              <BankAccountDialog draft={{ ...newAccountDraft(), name: '测试户', bankName: '中国银行', accountNo: '62229999', openingBalance: '0' }} used={false} onClose={onClose} />
            </ToastProvider>
          </MistRoot>,
        ),
      );
    renderBankDialog();
    store.workspace = { id: 'ws-a', revision: 4 };
    renderBankDialog();
    store.run.mockRejectedValueOnce(new Error('冲突'));
    await act(async () => { getByRole(document.body, 'button', { name: '保存账户' }).click(); });
    expect(store.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'finance.account.save' }),
      { expectedRevision: 0 },
    );
    expect(onClose).not.toHaveBeenCalled();
    store.workspace = { id: 'ws-b', revision: 9 };
    renderBankDialog();
    expect(onClose).toHaveBeenCalledTimes(1);

    // 4) useBankAccountCommand.execute: late resolve/reject after in-flight ws-a -> ws-b -> ws-a must NOT call done/onFail/setFailure
    const onLateClose = vi.fn();
    const onLateFail = vi.fn();
    const onScopeReset = vi.fn();
    let api!: ReturnType<typeof useBankAccountCommand>;
    function CmdHarness() {
      api = useBankAccountCommand(onScopeReset);
      return <div data-busy={String(api.busy)} data-failure={api.failure} />;
    }
    const renderHarness = () =>
      act(() => root.render(<MistRoot><ToastProvider><CmdHarness /></ToastProvider></MistRoot>));

    store.workspace = { id: 'ws-a', revision: 1 };
    renderHarness();
    let resolveLate!: (v: unknown) => void;
    store.run.mockReturnValueOnce(new Promise(res => { resolveLate = res; }));
    act(() => {
      void api.execute({ type: 'finance.account.save', payload: { name: '晚到', bankName: '中国银行', accountNo: '1', currency: 'USD', openingDate: '2026-01-01', openingBalance: 0 } }, onLateClose, onLateFail);
    });
    store.workspace = { id: 'ws-b', revision: 2 };
    renderHarness();
    store.workspace = { id: 'ws-a', revision: 3 };
    renderHarness();
    await act(async () => { resolveLate({ revision: 4 }); });
    expect(onLateClose).not.toHaveBeenCalled();
    expect(onLateFail).not.toHaveBeenCalled();
    expect(api.failure).toBe('');
    expect(api.busy).toBe(false);

    let rejectLate!: (e: Error) => void;
    store.run.mockReturnValueOnce(new Promise((_, rej) => { rejectLate = rej; }));
    act(() => {
      void api.execute({ type: 'finance.account.save', payload: { name: '晚到失败', bankName: '中国银行', accountNo: '2', currency: 'USD', openingDate: '2026-01-01', openingBalance: 0 } }, onLateClose, onLateFail);
    });
    store.workspace = { id: 'ws-b', revision: 5 };
    renderHarness();
    store.workspace = { id: 'ws-a', revision: 6 };
    renderHarness();
    await act(async () => { rejectLate(new Error('迟到错误')); });
    expect(onLateClose).not.toHaveBeenCalled();
    expect(onLateFail).not.toHaveBeenCalled();
    expect(api.failure).toBe('');
    expect(api.busy).toBe(false);
    expect(onScopeReset).toHaveBeenCalledTimes(4);
  });

  it('W158 red-team BLOCKER: does not crash render on >=13-digit settlement amount and blocks save cleanly', () => {
    renderDialog(newFxDraft('settlement', store.state));
    const dialog = getByRole(document.body, 'dialog');
    inputValue(dialog, '银行水单号', 'FX-OVERFLOW');
    inputValue(dialog, '卖出原币金额', '1000000000000');
    inputValue(dialog, '入账本币金额', '7100000000000');
    expect(dialog.textContent).not.toContain('成交汇率');
    act(() => getByRole(dialog, 'button', { name: '保存结汇' }).click());
    expect(dialog.textContent).toContain('原币金额请填正数，最多两位小数');
    expect(store.run).not.toHaveBeenCalled();

    // 正常 12 位以内金额仍显示精确成交汇率
    inputValue(dialog, '卖出原币金额', '1000');
    inputValue(dialog, '入账本币金额', '7123.45');
    expect(dialog.textContent).toContain('成交汇率 7.123450');
  });

  it('W166: sets min="0.01" on FX amounts, inputMode="decimal" on lock rate, uses ok-ink on gain, and clarifies PeriodCloseCard header/punctuation', async () => {
    renderDialog(newFxDraft('settlement', store.state));
    let dialog = getByRole(document.body, 'dialog');
    expect((getByLabelText(dialog, '卖出原币金额') as HTMLInputElement).getAttribute('min')).toBe('0.01');
    expect((getByLabelText(dialog, '入账本币金额') as HTMLInputElement).getAttribute('min')).toBe('0.01');

    act(() => root.render(<MistRoot><ToastProvider><FxDialog key="lock" state={store.state!} draft={newFxDraft('lock', store.state)} onClose={vi.fn()} /></ToastProvider></MistRoot>));
    dialog = getByRole(document.body, 'dialog');
    expect((getByLabelText(dialog, '原币金额') as HTMLInputElement).getAttribute('min')).toBe('0.01');
    expect((getByLabelText(dialog, '锁定汇率') as HTMLInputElement).getAttribute('inputmode')).toBe('decimal');

    store.state = {
      ...store.state!,
      periodCloses: [
        {
          month: '2026-08',
          closedAt: '2026-09-01T00:00:00Z',
          closedBy: '财务甲',
          note: '月度核对完成',
          reopened: { reason: '补登水单', actor: '主管乙', at: '2026-09-02T00:00:00Z' },
        },
        {
          month: '2026-07',
          closedAt: '2026-08-01T00:00:00Z',
          closedBy: '财务甲',
          note: '确认关闭',
        },
        {
          month: '2026-06',
          closedAt: '2026-07-01T00:00:00Z',
          closedBy: '财务甲',
          note: '财务报表',
          reopened: { reason: '已取消', actor: '确认关闭', at: '2026-07-02T00:00:00Z' },
        },
      ],
    };
    setInterfaceLanguage('zh-CN');
    act(() => root.render(<MistRoot><ToastProvider><PeriodCloseCard /></ToastProvider></MistRoot>));
    let closeTable = getByRole(host, 'table', { name: '结账记录' });
    expect(getByRole(closeTable, 'columnheader', { name: '结账人 / 日期' })).toBeTruthy();
    expect(closeTable.textContent).toContain('月度核对完成；反结账：补登水单（主管乙）');

    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    act(() => root.render(<MistRoot><ToastProvider><PeriodCloseCard /></ToastProvider></MistRoot>));
    closeTable = getByRole(host, 'table', { name: 'Close history' });
    expect(closeTable.textContent).toContain('月度核对完成; Reopen period: 补登水单 (主管乙)');
    // Dict-key-colliding user note / reopen reason / actor must NOT be translated by DataTable.
    expect(closeTable.textContent).toContain('确认关闭');
    expect(closeTable.textContent).toContain('财务报表; Reopen period: 已取消 (确认关闭)');
    setInterfaceLanguage('zh-CN');

    const revalState = {
      ...store.state!,
      fxRevaluations: [
        {
          id: 'rev-1',
          code: 'FXR-1',
          month: '2026-08',
          monthEnd: '2026-08-31',
          unrealized: 120.5,
          realized: 0,
          total: 120.5,
          lines: [],
          actor: '财务',
          createdAt: '2026-09-01T00:00:00Z',
        },
      ],
    };
    store.state = revalState as any;
    act(() => root.render(<MistRoot><ToastProvider><FxRevaluationCard /></ToastProvider></MistRoot>));
    const gainEl = [...host.querySelectorAll<HTMLElement>('.mist-num')].find(el => el.textContent?.includes('120.50'));
    expect(gainEl?.style.color).toBe('var(--mist-ok-ink)');
  });
});

describe('W178 finance bank accounts polish', () => {
  it('uses Shanghai platformBusinessDate on UTC-boundary timestamps, keeps dynamic note/void reason verbatim, and preserves dynamic Select labels in en-US', async () => {
    try {
      await ensureEnglishCatalogue();
      setInterfaceLanguage('en-US');

      store.marketQuotes = {
        fx: [{ currency: 'USD', settlementBuy: 7.0, publishedAt: '2026-01-31T20:00:00Z', source: 'BOC' }],
      };
      store.state = {
        ...store.state!,
        bankAccounts: [
          {
            id: 'ba-usd',
            code: 'BA-1',
            name: '确认关闭',
            bankName: '状态',
            accountNo: '1234567890123456',
            currency: 'USD',
            openingDate: '2026-01-01',
            openingBalance: 1000,
          },
          {
            id: 'ba-cny',
            code: 'BA-2',
            name: '保存',
            bankName: '取消',
            accountNo: '9876543210987654',
            currency: 'CNY',
            openingDate: '2026-01-01',
            openingBalance: 5000,
          },
        ] as any,
        fxRecords: [
          {
            id: 'lock-1',
            kind: 'lock',
            code: 'FXL-1',
            date: '2026-01-10',
            bankName: '状态',
            currency: 'USD',
            amount: 1000,
            rate: '7.10',
            localCurrency: 'CNY',
            settleBy: '2026-06-30',
            ref: '确认关闭',
            note: '',
            actor: 'Finance',
            createdAt: '2026-01-10T00:00:00Z',
          },
        ] as any,
        fxPeriodRates: [
          {
            id: 'r-utc',
            currency: 'USD',
            month: '2026-01',
            rate: '7.500000',
            source: '中国人民银行中间价',
            actor: 'Finance',
            createdAt: '2026-01-31T20:00:00Z',
            voided: { reason: '确认关闭', actor: 'Lead', at: '2026-02-01T00:00:00Z' },
          },
        ] as any,
        fxRevaluations: [
          {
            id: 'rev-utc',
            code: 'FXR-UTC',
            month: '2026-01',
            monthEnd: '2026-01-31',
            unrealized: 10,
            realized: 0,
            total: 10,
            lines: [],
            actor: 'Finance',
            createdAt: '2026-01-31T20:00:00Z',
            note: '保存',
            voided: { reason: '状态', actor: 'Lead', at: '2026-02-01T00:00:00Z' },
          },
        ] as any,
      };

      // 1. FxPeriodRatesCard: deviation publishedAt & createdAt convert UTC 2026-01-31T20:00:00Z -> 2026-02-01; void reason stays verbatim
      act(() => root.render(<MistRoot><ToastProvider><FxPeriodRatesCard /></ToastProvider></MistRoot>));
      const periodText = host.textContent || '';
      expect(periodText).toContain('2026-02-01');
      expect(periodText).not.toContain('2026-01-31');
      expect(periodText).toContain('Void: 确认关闭');
      expect(periodText).not.toContain('Confirm close');

      // 2. FxRevaluationCard: createdAt converts UTC 2026-01-31T20:00:00Z -> 2026-02-01; note & void reason stay verbatim
      act(() => root.render(<MistRoot><ToastProvider><FxRevaluationCard /></ToastProvider></MistRoot>));
      const revalTable = getByRole(host, 'table', { name: 'End-of-period exchange adjustments already recorded' });
      const revalText = revalTable.textContent || '';
      expect(revalText).toContain('2026-02-01');
      expect(revalText).toContain('保存');
      expect(revalText).toContain('Void: 状态');
      expect(revalText).not.toContain('Status');

      // 3. AccountAssignDialog: dynamic bank account option preserves label verbatim
      const receiptRow = { id: 'rc-1', code: 'RC-1', date: '2026-02-01', payer: 'ACME', amount: 100, remaining: 100, currency: 'USD', ref: '', state: 'unmatched' } as any;
      act(() => root.render(<MistRoot><ToastProvider><AccountAssignDialog state={store.state!} kind="receipt" row={receiptRow} onClose={vi.fn()} /></ToastProvider></MistRoot>));
      const assignDialog = getByRole(document.body, 'dialog');
      const assignSelect = assignDialog.querySelector('select') as HTMLSelectElement;
      const assignTexts = [...assignSelect.options].map(o => o.textContent || '');
      expect(assignTexts.some(t => t.includes('确认关闭') && t.includes('状态'))).toBe(true);
      expect(assignTexts.some(t => t.includes('Confirm close') || t.includes('Status'))).toBe(false);

      // 4. FxDialog (settlement): accountOptions & lockId options preserve dynamic labels verbatim while placeholders translate
      const draft = newFxDraft('settlement', store.state!);
      act(() => root.render(<MistRoot><ToastProvider><FxDialog state={store.state!} draft={draft} onClose={vi.fn()} /></ToastProvider></MistRoot>));
      const fxDialog = getByRole(document.body, 'dialog');
      const fxSelects = [...fxDialog.querySelectorAll('select')];
      const allOptionTexts = fxSelects.flatMap(sel => [...sel.options].map(o => o.textContent || ''));
      expect(allOptionTexts.some(t => t.includes('确认关闭') && t.includes('状态'))).toBe(true);
      expect(allOptionTexts.some(t => t.includes('保存') && t.includes('取消'))).toBe(true);
      expect(allOptionTexts.some(t => t.includes('FXL-1') && t.includes('确认关闭'))).toBe(true);
      expect(allOptionTexts.some(t => t.includes('Confirm close') || t.includes('Cancel'))).toBe(false);

      // 5. safeBusinessDate: empty & invalid timestamps do not throw RangeError
      store.marketQuotes = {
        fx: [{ currency: 'USD', settlementBuy: 7.0, publishedAt: '2026-01-bad', source: 'BOC' }],
      };
      store.state = {
        ...store.state!,
        fxPeriodRates: [
          {
            id: 'r-empty',
            currency: 'USD',
            month: '2026-01',
            rate: '7.500000',
            source: '中国人民银行中间价',
            actor: 'Finance',
            createdAt: '',
          },
          {
            id: 'r-bad',
            currency: 'EUR',
            month: '2026-01',
            rate: '7.900000',
            source: '中国人民银行中间价',
            actor: 'Finance',
            createdAt: '2026-01-bad',
          },
        ] as any,
        fxRevaluations: [
          {
            id: 'rev-bad',
            code: 'FXR-BAD',
            month: '2026-01',
            monthEnd: '2026-01-31',
            unrealized: 10,
            realized: 0,
            total: 10,
            lines: [],
            actor: 'Finance',
            createdAt: '2026-01-bad',
          },
          {
            id: 'rev-empty',
            code: 'FXR-EMPTY',
            month: '2025-12',
            monthEnd: '2025-12-31',
            unrealized: 5,
            realized: 0,
            total: 5,
            lines: [],
            actor: 'Finance',
            createdAt: '',
          },
        ] as any,
      };
      expect(() => act(() => root.render(<MistRoot><ToastProvider><FxPeriodRatesCard /></ToastProvider></MistRoot>))).not.toThrow();
      expect(host.textContent).toContain('2026-01-ba');
      expect(() => act(() => root.render(<MistRoot><ToastProvider><FxRevaluationCard /></ToastProvider></MistRoot>))).not.toThrow();
      expect(host.textContent).toContain('2026-01-ba');
      expect(host.textContent).toContain('FXR-EMPTY');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});
