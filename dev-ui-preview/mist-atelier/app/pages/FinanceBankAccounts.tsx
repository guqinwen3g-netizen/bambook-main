import { interfaceLocale, uiText, ui, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import {businessNow, safeBusinessDate} from '../runtime/businessClock';
/** 公司银行账户台账：登记账户与期初、逐笔流水归属账户。余额 = 期初 + 已归属到账 − 已归属付款，按原币，不折算汇率。 */
import React from 'react';
import { Banner, Button, Card, CardHeader, DataTable, Dialog, EmptyState, Field, FormGrid, Pagination, Pill, Select, TextInput, useToast } from '../../../../components/mist';
import { FX_DEVIATION_THRESHOLD, FX_REVAL_KIND_LABEL, fxPrevMonth, fxRateDeviations, fxRevaluationPreview, readFxPeriodRates, readFxRevaluations, type FxPeriodRate, type FxRevalLine, type FxRevaluation } from '../../../../server/src/shared/mistFxRates';
import { ModuleEditorDialog, type ModuleEditorSpec } from './modules/ModuleWorkbench';
import { MIST_FINANCE_SCOPES } from '../../../../server/src/shared/mistFinancePermissions';
import type { MistBankAccount, MistCommand, MistFxRecord, MistPayment, MistReceipt, MistState } from '../../../../server/src/shared/mistWorkspace';
import { mistFinanceCommandPermission, mistFxLocalMinor, mistFxLockUsage, mistFxRate, mistMoneyMinor, mistReceiptSettledMinor } from '../../../../server/src/shared/mistWorkspacePure';
import { platformBusinessDate } from '../../../../server/src/shared/mistPlatform';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { latestClosedMonth } from '../../../../server/src/shared/mistPeriodClose';
import { useMistWorkspace } from '../runtime/workspace';
import { useMistSession } from '../runtime/auth';
import { useMarketQuotes } from '../runtime/marketQuotes';
import { OptionInput } from './OptionInput';
import { BANKS, CURRENCIES, FX_RATE_SOURCES } from '../runtime/tradeOptions';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { useTablePagination } from './modules/pageKit';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';

export const bankMoney = (amount: number, currency: string) => Number.isFinite(amount) ? `${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}` : '—';
export const accountLabel = (a: MistBankAccount) => `${a.name} · ${a.bankName} ${ui`尾号 ${a.accountNo.slice(-4)}`}`;

type ScopeParts = { sessionKey: string; userId: string; workspaceId: string };
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
const scopePartsKey = (p: ScopeParts) => `${p.sessionKey}\0${p.userId}\0${p.workspaceId}`;
const scopePartsEqual = (a: ScopeParts, b: ScopeParts) =>
  a.sessionKey === b.sessionKey && a.userId === b.userId && a.workspaceId === b.workspaceId;
const isColdHydrate = (prev: ScopeParts, next: ScopeParts) =>
  prev.workspaceId === '' && next.workspaceId !== '' && prev.userId === next.userId && prev.sessionKey === next.sessionKey;

function useLockedRevision(scope: ScopeParts, rawRevision: unknown, onScopeReset?: () => void, getLiveRevision?: () => number | undefined) {
  const scopeKey = scopePartsKey(scope);
  const renderedRevision = validRevision(rawRevision);
  const latestScopeRef = React.useRef(scopeKey);
  const latestRenderedRef = React.useRef<number | undefined>(renderedRevision);
  latestScopeRef.current = scopeKey;
  latestRenderedRef.current = renderedRevision;
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const getLiveRevisionRef = React.useRef(getLiveRevision);
  getLiveRevisionRef.current = getLiveRevision;
  const readLiveRevision = () => {
    const g = validRevision(getLiveRevisionRef.current?.());
    const p = activeScopeRef.current === latestScopeRef.current
      ? (renderedRevisionRef.current !== undefined && latestRenderedRef.current !== undefined
        ? Math.max(renderedRevisionRef.current, latestRenderedRef.current)
        : (latestRenderedRef.current ?? renderedRevisionRef.current))
      : latestRenderedRef.current;
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const activeScopeRef = React.useRef(scopeKey);
  const prevScopePartsRef = React.useRef<ScopeParts>(scope);
  const scopeEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const onScopeResetRef = React.useRef(onScopeReset);
  onScopeResetRef.current = onScopeReset;

  const syncRevision = (rev: number | undefined) => {
    if (ackRevisionRef.current !== undefined && rev !== undefined && rev >= ackRevisionRef.current) {
      ackRevisionRef.current = undefined;
    }
    if (consumedRevisionRef.current !== undefined && rev !== undefined && rev > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
  };

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scopeEpochRef.current += 1;
    };
  }, []);

  React.useLayoutEffect(() => {
    const prev = prevScopePartsRef.current;
    renderedRevisionRef.current = renderedRevision;
    if (scopePartsEqual(prev, scope)) {
      activeScopeRef.current = scopeKey;
      syncRevision(renderedRevision);
      return;
    }
    prevScopePartsRef.current = scope;
    activeScopeRef.current = scopeKey;
    if (isColdHydrate(prev, scope)) {
      syncRevision(renderedRevision);
      return;
    }
    scopeEpochRef.current += 1;
    ackRevisionRef.current = undefined;
    consumedRevisionRef.current = undefined;
    onScopeResetRef.current?.();
  }, [scope.sessionKey, scope.userId, scope.workspaceId, scopeKey, renderedRevision]);

  const captureRevision = (): number | undefined => {
    if (activeScopeRef.current !== latestScopeRef.current) {
      return validRevision(getLiveRevisionRef.current?.()) ?? latestRenderedRef.current;
    }
    const live = readLiveRevision();
    syncRevision(live);
    if (ackRevisionRef.current !== undefined) {
      return live !== undefined && live > ackRevisionRef.current ? live : ackRevisionRef.current;
    }
    if (consumedRevisionRef.current !== undefined) {
      return undefined;
    }
    return live;
  };

  const resolveSubmitRevision = (openedRevision: number | undefined): number | undefined => {
    if (openedRevision === undefined) return undefined;
    if (activeScopeRef.current !== latestScopeRef.current) return openedRevision;
    if (consumedRevisionRef.current !== undefined && openedRevision <= consumedRevisionRef.current) {
      return undefined;
    }
    return openedRevision;
  };

  const recordCommitted = (usedRevision: number | undefined, receipt: unknown): number | undefined => {
    const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
    if (nextRev !== undefined) {
      if (consumedRevisionRef.current !== undefined) {
        if (nextRev > consumedRevisionRef.current) {
          consumedRevisionRef.current = undefined;
        } else {
          return undefined;
        }
      }
      const live = renderedRevisionRef.current;
      const effective = Math.max(nextRev, live ?? 0, ackRevisionRef.current ?? 0);
      ackRevisionRef.current = live === undefined || effective > live ? effective : undefined;
      return effective;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined
        ? usedRevision
        : Math.max(consumedRevisionRef.current, usedRevision);
      if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= consumedRevisionRef.current) {
        ackRevisionRef.current = undefined;
      }
    }
    return undefined;
  };

  const resetConsumedOnConflict = (nextLive?: number | undefined) => {
    consumedRevisionRef.current = undefined;
    if (nextLive !== undefined) {
      renderedRevisionRef.current = nextLive;
      syncRevision(nextLive);
    }
  };

  const runLocked = async (
    run: (command: MistCommand, options?: { expectedRevision?: number }) => Promise<unknown>,
    command: MistCommand,
    openedRevision: number | { current: number | undefined } | undefined,
    getLiveRevision?: () => number | undefined,
  ) => {
    const boundScope = activeScopeRef.current;
    const boundEpoch = scopeEpochRef.current;
    const rawRev = typeof openedRevision === 'object' && openedRevision !== null ? openedRevision.current : openedRevision;
    const usedRevision = resolveSubmitRevision(rawRev);
    try {
      const receipt = usedRevision === undefined
        ? await run(command)
        : await run(command, { expectedRevision: usedRevision });
      if (mountedRef.current && activeScopeRef.current === boundScope && scopeEpochRef.current === boundEpoch) {
        recordCommitted(usedRevision, receipt);
      }
      return receipt;
    } catch (err) {
      const errObj = err as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
      if (
        mountedRef.current &&
        activeScopeRef.current === boundScope &&
        scopeEpochRef.current === boundEpoch &&
        activeScopeRef.current === latestScopeRef.current &&
        (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT')
      ) {
        const g = validRevision(getLiveRevision?.() ?? getLiveRevisionRef.current?.());
        const p = renderedRevisionRef.current !== undefined && latestRenderedRef.current !== undefined
          ? Math.max(renderedRevisionRef.current, latestRenderedRef.current)
          : (latestRenderedRef.current ?? renderedRevisionRef.current);
        const refreshed = g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
        resetConsumedOnConflict(refreshed);
        if (typeof openedRevision === 'object' && openedRevision !== null && refreshed !== undefined) {
          openedRevision.current = refreshed;
        }
      }
      throw err;
    }
  };

  return {
    scopeKey,
    mountedRef,
    activeScopeRef,
    scopeEpochRef,
    captureRevision,
    resolveSubmitRevision,
    recordCommitted,
    resetConsumedOnConflict,
    runLocked,
  };
}

/** 财务账户动作的执行器：先按命令权限拦截，失败信息留在弹窗里。 */
export function useBankAccountCommand(onScopeReset?: () => void) {
  const { workspace, run, loading, saving, pending, pendingCreate, getLiveRevision } = useMistWorkspace(), session = useMistSession();
  const hasPending = Boolean(pending || pendingCreate);
  const isRowScoped = Array.isArray(workspace?.access?.manageableCustomerIds);
  const readLiveRev = () => {
    const g = validRevision(getLiveRevision?.());
    const p = validRevision(workspace?.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const scope: ScopeParts = {
    sessionKey: session.sessionKey ?? '',
    userId: session.user?.id != null ? String(session.user.id) : '',
    workspaceId: workspace?.id ?? '',
  };
  const [working, setWorking] = React.useState(false), [failure, setFailure] = React.useState('');
  const actionLockRef = React.useRef<symbol | null>(null);
  const dialogRevisionRef = React.useRef<number | undefined>(readLiveRev());
  const hasExecutedRef = React.useRef(false);
  const onScopeResetRef = React.useRef(onScopeReset);
  onScopeResetRef.current = onScopeReset;
  const revLock = useLockedRevision(scope, readLiveRev(), () => {
    actionLockRef.current = null;
    hasExecutedRef.current = false;
    dialogRevisionRef.current = readLiveRev();
    setWorking(false);
    setFailure('');
    onScopeResetRef.current?.();
  }, getLiveRevision);
  React.useEffect(() => {
    if (!hasExecutedRef.current && dialogRevisionRef.current === undefined) {
      dialogRevisionRef.current = revLock.captureRevision();
    }
  }, [workspace?.revision]);
  // Unknown acknowledgements keep mutations locked, but the user must be able to close the dialog and reach page recovery.
  const inFlight = working || loading || saving, busy = inFlight || hasPending, canWrite = session.hasPermission(MIST_FINANCE_SCOPES.voucher) && !isRowScoped, canLock = session.hasPermission('fx:lock') && !isRowScoped;
  const execute = async (command: MistCommand, done: () => void, onFail?: () => void) => {
    const permission = mistFinanceCommandPermission(command);
    if (isRowScoped || (permission && !session.hasPermission(permission as any))) { setFailure('没有办理此项财务动作的权限。'); onFail?.(); return; }
    if (busy || actionLockRef.current) { onFail?.(); return; }
    const token = Symbol('bankAccountAction');
    const boundScope = revLock.activeScopeRef.current;
    const boundEpoch = revLock.scopeEpochRef.current;
    const usedRevision = revLock.resolveSubmitRevision(dialogRevisionRef.current);
    actionLockRef.current = token;
    hasExecutedRef.current = true;
    setWorking(true); setFailure('');
    try {
      const receipt = usedRevision === undefined
        ? await run(command)
        : await run(command, { expectedRevision: usedRevision });
      if (!revLock.mountedRef.current || revLock.activeScopeRef.current !== boundScope || revLock.scopeEpochRef.current !== boundEpoch) return;
      dialogRevisionRef.current = revLock.recordCommitted(usedRevision, receipt);
      done();
    } catch (problem) {
      if (!revLock.mountedRef.current || revLock.activeScopeRef.current !== boundScope || revLock.scopeEpochRef.current !== boundEpoch) return;
      const errObj = problem as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
      if (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') {
        const liveNow = readLiveRev();
        revLock.resetConsumedOnConflict(liveNow);
        const refreshed = liveNow ?? revLock.captureRevision();
        if (refreshed !== undefined) dialogRevisionRef.current = refreshed;
      }
      setFailure(problem instanceof Error ? problem.message : '操作失败，请重试');
      onFail?.();
    } finally {
      if (actionLockRef.current === token) actionLockRef.current = null;
      if (revLock.mountedRef.current && revLock.activeScopeRef.current === boundScope && revLock.scopeEpochRef.current === boundEpoch) {
        setWorking(false);
      }
    }
  };
  return { execute, busy, inFlight, pending: hasPending, failure, setFailure, canWrite, canLock };
}

type AccountDraft = { id?: string; name: string; bankName: string; accountNo: string; currency: string; openingDate: string; openingBalance: string };
export const newAccountDraft = (): AccountDraft => ({ name: '', bankName: '', accountNo: '', currency: 'USD', openingDate: platformBusinessDate(businessNow()), openingBalance: '' });
export const editAccountDraft = (a: MistBankAccount): AccountDraft => ({ id: a.id, name: a.name, bankName: a.bankName, accountNo: a.accountNo, currency: a.currency, openingDate: a.openingDate, openingBalance: String(a.openingBalance) });
const accountDraftSnapshot = (d: AccountDraft) => JSON.stringify([d.id || '', d.name, d.bankName, d.accountNo, d.currency, d.openingDate, d.openingBalance]);

export function BankAccountDialog({ draft, used, openingLocked = false, onClose }: { draft: AccountDraft; used: boolean; openingLocked?: boolean; onClose: () => void }) {
  const { execute, busy, inFlight, pending, failure, canWrite } = useBankAccountCommand(onClose), toast = useToast();
  const [form, setForm] = React.useState(draft), [local, setLocal] = React.useState('');
  const initialSnapshotRef = React.useRef(accountDraftSnapshot(draft));
  const dirty = canWrite && !pending && accountDraftSnapshot(form) !== initialSnapshotRef.current;
  const unsaved = useUnsavedGuard({ dirty });
  const prevCanWriteRef = React.useRef(canWrite);
  React.useEffect(() => {
    if (inFlight) return;
    const hadPerm = prevCanWriteRef.current;
    prevCanWriteRef.current = canWrite;
    if (hadPerm && !canWrite) {
      unsaved.release();
      onClose();
    }
  }, [canWrite, inFlight, onClose]);
  const requestClose = () => { if (!inFlight) unsaved.guard(onClose); };
  const openingDisabled = used || openingLocked;
  const set = (key: keyof AccountDraft) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value });
  const submit = () => {
    const opening = Number(form.openingBalance);
    if (!form.name.trim() || !form.bankName.trim() || !form.accountNo.trim()) return setLocal('请填写账户名称、开户行和银行账号。');
    if (!/^[A-Za-z]{3}$/.test(form.currency.trim())) return setLocal('币种请填三位代码，如 USD、CNY。');
    if (!isCalendarDay(form.openingDate.trim())) return setLocal('请填写有效的期初日期。');
    if (form.openingDate.trim() > platformBusinessDate(businessNow())) return setLocal('期初日期不能晚于今天。');
    if (!form.openingBalance.trim() || !Number.isFinite(opening) || !/^-?\d{1,12}(\.\d{1,2})?$/.test(form.openingBalance.trim())) return setLocal('期初余额请填最多两位小数的金额（透支可填负数）。');
    setLocal('');
    unsaved.release();
    void execute(
      { type: 'finance.account.save', payload: { ...(form.id ? { id: form.id } : {}), name: form.name, bankName: form.bankName, accountNo: form.accountNo, currency: form.currency.trim().toUpperCase(), openingDate: form.openingDate, openingBalance: opening } },
      () => { toast(form.id ? '账户已更新' : '账户已登记，可把流水归属到该账户'); onClose(); },
      () => { unsaved.restore(); },
    );
  };
  const message = local || failure;
  return <>
    <Dialog open onClose={requestClose} width={640} title={uiText(form.id ? '编辑银行账户' : '新增银行账户')} description={uiText("一个账户一个币种。期初余额为期初日期当天开始前的银行余额，期初日之前的流水不能归属到该账户。")}
      footer={<><Button disabled={inFlight} onClick={requestClose}>{uiText(pending ? "关闭" : "取消")}</Button><Button variant="primary" loading={inFlight} disabled={busy || !canWrite} data-ai-guide="finance.account-save" data-ai-guide-label={uiText("保存账户")} onClick={submit}>{uiText("保存账户")}</Button></>}>
      <div className="mist-col">
        {message && <Banner tone="bad" title={uiText("还不能保存")}>{uiText(message)}</Banner>}
        {!canWrite && <Banner tone="warn" title={uiText("只读")}>{uiText("需要付款凭证权限才能维护账户。")}</Banner>}
        {used && <Banner title={uiText("已有流水或结汇记入")}>{uiText("币种、期初日期和期初余额已锁定；如需更正，请先解除相关流水归属或冲回结汇。")}</Banner>}
        {openingLocked && <Banner title={uiText("期初月份已结账")}>{uiText("币种、期初日期和期初余额已锁定；如需更正，请先反结账。")}</Banner>}
        <fieldset className="mist-form-lock" disabled={busy || !canWrite}><FormGrid>
          <Field label={uiText("账户名称")} required><TextInput aria-label={uiText("账户名称")} disabled={busy || !canWrite} value={form.name} onChange={set('name')} placeholder={uiText("如 美元收款户")} /></Field>
          <Field label={uiText("开户行")} required><OptionInput ariaLabel="开户行" disabled={busy || !canWrite} options={BANKS} value={form.bankName} onChange={bankName => setForm({ ...form, bankName })} /></Field>
          <Field label={uiText("银行账号")} required><TextInput name="accountNo" data-ai-sensitive="true" aria-label={uiText("银行账号")} disabled={busy || !canWrite} value={form.accountNo} onChange={set('accountNo')} /></Field>
          <Field label={uiText("币种")} required><OptionInput ariaLabel="币种" strict options={CURRENCIES} value={form.currency} disabled={openingDisabled || busy || !canWrite} onChange={currency => setForm({ ...form, currency })} /></Field>
          <Field label={uiText("期初日期")} required><TextInput aria-label={uiText("期初日期")} type="date" value={form.openingDate} disabled={openingDisabled || busy || !canWrite} onChange={set('openingDate')} /></Field>
          <Field label={uiText("期初余额")} required hint={uiText("按银行对账单填写原币金额")}><TextInput aria-label={uiText("期初余额")} type="number" step="0.01" value={form.openingBalance} disabled={openingDisabled || busy || !canWrite} onChange={set('openingBalance')} /></Field>
        </FormGrid></fieldset>
      </div>
    </Dialog>
    {unsaved.dialog}
  </>;
}

/** 流水归属账户：只列同币种、期初日不晚于交易日的账户；改归属或解除须写原因。 */
export function AccountAssignDialog({ state, kind, row, onClose }: { state: MistState; kind: 'receipt' | 'payment'; row: MistReceipt | MistPayment; onClose: () => void }) {
  const { execute, busy, inFlight, pending, failure, canWrite } = useBankAccountCommand(onClose), toast = useToast();
  const options = (state.bankAccounts || []).filter(a => !a.closed && a.currency === row.currency && a.openingDate <= row.date);
  const initialAccountId = row.accountId || options[0]?.id || '';
  const [accountId, setAccountId] = React.useState(initialAccountId), [reason, setReason] = React.useState(''), [local, setLocal] = React.useState('');
  const dirty = canWrite && !pending && (accountId !== initialAccountId || reason.trim() !== '');
  const unsaved = useUnsavedGuard({ dirty });
  const prevCanWriteRef = React.useRef(canWrite);
  React.useEffect(() => {
    if (inFlight) return;
    const hadPerm = prevCanWriteRef.current;
    prevCanWriteRef.current = canWrite;
    if (hadPerm && !canWrite) {
      unsaved.release();
      onClose();
    }
  }, [canWrite, inFlight, onClose]);
  const requestClose = () => { if (!inFlight) unsaved.guard(onClose); };
  const changing = !!row.accountId, same = (row.accountId || '') === accountId;
  const submit = () => {
    if (same) return setLocal(accountId ? '该流水已归属此账户。' : '请选择账户。');
    if (changing && !reason.trim()) return setLocal('调整或解除已有归属须写原因。');
    setLocal('');
    unsaved.release();
    void execute({ type: 'finance.account.assign', payload: { kind, id: row.id, accountId: accountId || null, ...(reason.trim() ? { reason } : {}) } }, () => { toast(accountId ? '已归属账户，余额已重算' : '已解除账户归属'); onClose(); }, () => unsaved.restore());
  };
  const message = local || failure;
  return <><Dialog open onClose={requestClose} width={560} title={uiText("归属公司银行账户")} description={`${row.code} · ${row.date} · ${bankMoney(row.amount, row.currency)}`} preserveDescription
    footer={<><Button disabled={inFlight} onClick={requestClose}>{uiText(pending ? "关闭" : "取消")}</Button><Button variant="primary" loading={inFlight} disabled={busy || !canWrite || (!options.length && !changing)} onClick={submit}>{uiText(accountId || !changing ? '确认归属' : '解除归属')}</Button></>}>
    <div className="mist-col">
      {message && <Banner tone="bad" title={uiText("还不能保存")}>{uiText(message)}</Banner>}
      {!options.length && <Banner tone="warn" title={ui`没有可用的 ${row.currency} 账户`}>{uiText("请先在“账户与余额”新增 ")}{row.currency}{uiText(" 账户，且期初日期不晚于 ")}{row.date}。</Banner>}
      <fieldset className="mist-form-lock" disabled={busy || !canWrite}><FormGrid>
        <Field label={uiText("银行账户")} required><Select aria-label={uiText("银行账户")} disabled={busy || !canWrite} value={accountId} options={[...(changing ? [{ value: '', label: '解除归属' }] : []), ...options.map(a => ({ value: a.id, label: `${a.code} · ${accountLabel(a)}`, preserveLabel: true }))]} onChange={e => setAccountId(e.target.value)} /></Field>
        {changing && <Field label={uiText("调整原因")} required><TextInput aria-label={uiText("调整原因")} disabled={busy || !canWrite} value={reason} onChange={e => setReason(e.target.value)} /></Field>}
      </FormGrid></fieldset>
    </div>
  </Dialog>{unsaved.dialog}</>;
}

export type FxDraft = { kind: 'lock' | 'settlement'; date: string; bankName: string; currency: string; amount: string; rate: string; localCurrency: string; settleBy: string; ref: string; note: string; fromAccountId: string; toAccountId: string; localAmount: string; lockId: string };
export const newFxDraft = (kind: 'lock' | 'settlement', state: MistState | null, lockId = ''): FxDraft => {
  const lock = (state?.fxRecords || []).find(r => r.id === lockId), accounts = (state?.bankAccounts || []).filter(a => !a.closed);
  const from = accounts.find(a => a.currency === (lock?.currency || 'USD')) || accounts.find(a => a.currency !== 'CNY') || accounts[0], to = accounts.find(a => a.currency === (lock?.localCurrency || 'CNY') && a.id !== from?.id && (!from || a.currency !== from.currency));
  return { kind, date: platformBusinessDate(businessNow()), bankName: lock?.bankName || from?.bankName || '', currency: lock?.currency || from?.currency || 'USD', amount: '', rate: '', localCurrency: lock?.localCurrency || 'CNY', settleBy: '', ref: '', note: '', fromAccountId: from?.id || '', toAccountId: to?.id || '', localAmount: '', lockId };
};
const parseMoneyMinor = (v: string): number | null => {
  const s = v.trim();
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  const minor = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return Number.isSafeInteger(minor) ? minor : null;
};
const amountOk = (v: string) => { const m = parseMoneyMinor(v); return m !== null && m > 0; };
const linksTotalMinor = (value: Links) => Object.values(value).reduce((sum, raw) => { const m = parseMoneyMinor(raw); return m !== null && m > 0 ? sum + m : sum; }, 0);
const normalizedLinks = (value: Links) => Object.entries(value)
  .filter(([, v]) => v.trim() !== '')
  .sort(([a], [b]) => a.localeCompare(b));
const fxDialogSnapshot = (f: FxDraft, value: Links) => JSON.stringify([
  f.kind, f.date, f.bankName, f.currency, f.amount, f.rate,
  f.localCurrency, f.settleBy, f.ref, f.note,
  f.fromAccountId, f.toAccountId, f.localAmount, f.lockId,
  normalizedLinks(value),
]);

/** 锁汇：登记银行远期合同；结汇：按银行水单登记卖出原币与入账本币，汇率由实际金额得出。 */
export function FxDialog({ state, draft, initialLinks, onClose }: { state: MistState; draft: FxDraft; initialLinks?: Record<string, string>; onClose: () => void }) {
  const { execute, busy, inFlight, pending, failure, canWrite: canVoucher, canLock } = useBankAccountCommand(onClose), toast = useToast();
  const canWrite = draft.kind === 'lock' ? canLock : canVoucher;
  const accounts = state.bankAccounts || [];
  const isCnyAccount = (account?: MistBankAccount) => account?.currency.trim().toUpperCase() === 'CNY';
  const lockMatches = (lockId: string, nextFrom?: MistBankAccount, nextTo?: MistBankAccount, settleDate?: string) => {
    if (!lockId) return true;
    const lock = (state.fxRecords || []).find(r => r.id === lockId && r.kind === 'lock' && !r.reversed);
    if (!lock) return false;
    if (settleDate && lock.date > settleDate) return false;
    if (nextFrom && lock.currency !== nextFrom.currency) return false;
    if (nextTo && lock.localCurrency !== nextTo.currency) return false;
    return true;
  };
  const [initialLinksState] = React.useState<Links>(() => isCnyAccount(accounts.find(a => a.id === draft.fromAccountId)) ? {} : (initialLinks || {}));
  const [form, setForm] = React.useState(draft), [local, setLocal] = React.useState(''), [links, setLinks] = React.useState<Links>(initialLinksState);
  const initialSnapshotRef = React.useRef(fxDialogSnapshot(draft, initialLinksState));
  const dirty = canWrite && !pending && fxDialogSnapshot(form, links) !== initialSnapshotRef.current;
  const unsaved = useUnsavedGuard({ dirty });
  const prevCanWriteRef = React.useRef(canWrite);
  React.useEffect(() => {
    if (inFlight) return;
    const hadPerm = prevCanWriteRef.current;
    prevCanWriteRef.current = canWrite;
    if (hadPerm && !canWrite) {
      unsaved.release();
      onClose();
    }
  }, [canWrite, inFlight, onClose]);
  const requestClose = () => { if (!inFlight) unsaved.guard(onClose); };
  const set = (key: keyof FxDraft) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [key]: e.target.value });
  const handleLinksChange = (next: Links) => {
    const prevTotal = linksTotalMinor(links);
    const nextTotal = linksTotalMinor(next);
    setLinks(next);
    setForm(cur => {
      const amt = cur.amount.trim();
      const matchesPrev = !amt || (amountOk(amt) && Math.round(Number(amt) * 100) === prevTotal) || (prevTotal === 0 && Number(amt) === 0);
      if (!matchesPrev) return cur;
      return { ...cur, amount: nextTotal > 0 ? (nextTotal / 100).toFixed(2) : '' };
    });
  };
  const handleFromAccountChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextAccountId = e.target.value;
    const nextFrom = accounts.find(a => a.id === nextAccountId);
    const prevTotal = linksTotalMinor(links);
    setLinks({});
    setLocal('');
    setForm(cur => {
      const curTo = accounts.find(a => a.id === cur.toAccountId);
      const nextToId = nextFrom && curTo && curTo.currency === nextFrom.currency ? '' : cur.toAccountId;
      const nextTo = nextToId ? curTo : undefined;
      const nextLockId = lockMatches(cur.lockId, nextFrom, nextTo, cur.date) ? cur.lockId : '';
      const amt = cur.amount.trim();
      const matchesPrev = prevTotal > 0 && amountOk(amt) && Math.round(Number(amt) * 100) === prevTotal;
      return { ...cur, fromAccountId: nextAccountId, toAccountId: nextToId, lockId: nextLockId, ...(matchesPrev ? { amount: '' } : {}) };
    });
  };
  const handleToAccountChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextToId = e.target.value;
    const nextTo = accounts.find(a => a.id === nextToId);
    setLocal('');
    setForm(cur => {
      const curFrom = accounts.find(a => a.id === cur.fromAccountId);
      const validToId = curFrom && nextTo && curFrom.currency === nextTo.currency ? '' : nextToId;
      const resolvedTo = validToId ? nextTo : undefined;
      const nextLockId = lockMatches(cur.lockId, curFrom, resolvedTo, cur.date) ? cur.lockId : '';
      return { ...cur, toAccountId: validToId, lockId: nextLockId };
    });
  };
  const from = accounts.find(a => a.id === form.fromAccountId), to = accounts.find(a => a.id === form.toAccountId);
  const sellingCny = isCnyAccount(from);
  const toForeign = Boolean(to && !isCnyAccount(to));
  const eligibleReceiptIdsFor = (accountId: string, date: string) => new Set(
    (state.receipts || [])
      .filter(r => r.accountId === accountId && r.date <= date && Math.round(r.amount * 100) - mistReceiptSettledMinor(state, r.id) > 0)
      .map(r => r.id),
  );
  const handleDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextDate = e.target.value;
    if (form.kind !== 'settlement') {
      setForm(cur => ({ ...cur, date: nextDate }));
      return;
    }
    const curFrom = accounts.find(a => a.id === form.fromAccountId);
    const curTo = accounts.find(a => a.id === form.toAccountId);
    const nextFromId = curFrom && (!nextDate || !curFrom.openingDate || curFrom.openingDate <= nextDate) ? form.fromAccountId : '';
    const nextToId = curTo && (!nextDate || !curTo.openingDate || curTo.openingDate <= nextDate) ? form.toAccountId : '';
    const nextFrom = nextFromId ? curFrom : undefined;
    const nextTo = nextToId ? curTo : undefined;
    const nextLockId = lockMatches(form.lockId, nextFrom, nextTo, nextDate) ? form.lockId : '';
    if (!nextFromId || isCnyAccount(nextFrom)) {
      const prevTotal = linksTotalMinor(links);
      if (Object.keys(links).length) setLinks({});
      setForm(cur => {
        const amt = cur.amount.trim();
        const matchesPrev = prevTotal > 0 && amountOk(amt) && Math.round(Number(amt) * 100) === prevTotal;
        return { ...cur, date: nextDate, fromAccountId: nextFromId, toAccountId: nextToId, lockId: nextLockId, ...(matchesPrev ? { amount: '' } : {}) };
      });
      return;
    }
    const eligible = eligibleReceiptIdsFor(nextFromId, nextDate);
    const nextLinks: Links = {};
    let removed = false;
    for (const [id, val] of Object.entries(links)) {
      if (eligible.has(id)) nextLinks[id] = val;
      else if (val.trim()) removed = true;
    }
    if (!removed) {
      setForm(cur => ({ ...cur, date: nextDate, fromAccountId: nextFromId, toAccountId: nextToId, lockId: nextLockId }));
      return;
    }
    const prevTotal = linksTotalMinor(links);
    const nextTotal = linksTotalMinor(nextLinks);
    setLinks(nextLinks);
    setForm(cur => {
      const amt = cur.amount.trim();
      const matchesPrev = prevTotal > 0 && amountOk(amt) && Math.round(Number(amt) * 100) === prevTotal;
      return { ...cur, date: nextDate, fromAccountId: nextFromId, toAccountId: nextToId, lockId: nextLockId, ...(matchesPrev ? { amount: nextTotal > 0 ? (nextTotal / 100).toFixed(2) : '' } : {}) };
    });
  };
  const locks = (state.fxRecords || []).filter(r => r.kind === 'lock' && !r.reversed && (!form.date || r.date <= form.date) && (!from || r.currency === from.currency) && (!to || r.localCurrency === to.currency)).map(r => ({ r, left: mistFxLockUsage(state, r.id).remaining })).filter(x => x.left > 0);
  const derivedRate = (amount: string, localAmount: string): string => {
    if (!amountOk(amount) || !amountOk(localAmount)) return '';
    try {
      return mistFxRate(Number(amount), Number(localAmount));
    } catch {
      return '';
    }
  };
  const settle = form.kind === 'settlement', derived = settle ? derivedRate(form.amount, form.localAmount) : '';
  const submit = () => {
    const todayDay = platformBusinessDate(businessNow());
    if (!isCalendarDay(form.date.trim()) || form.date.trim() > todayDay) return setLocal(settle ? '结汇日期不能为空且不能晚于今天。' : '锁汇日期不能为空且不能晚于今天。');
    if (!amountOk(form.amount)) return setLocal(sellingCny ? '卖出金额请填正数，最多两位小数。' : '原币金额请填正数，最多两位小数。');
    if (!form.ref.trim()) return setLocal(settle ? '请填写银行水单号。' : '请填写锁汇合同号。');
    if (settle) {
      if (!from || !to) return setLocal('请选择卖出账户和入账账户。');
      if (form.date && from.openingDate && form.date < from.openingDate) return setLocal('卖出账户开户日期晚于结汇日期，请更换账户或核对日期。');
      if (form.date && to.openingDate && form.date < to.openingDate) return setLocal('入账账户开户日期晚于结汇日期，请更换账户或核对日期。');
      if (from.currency === to.currency) return setLocal('卖出账户与入账账户须为不同币种。');
      if (!amountOk(form.localAmount)) return setLocal(sellingCny || toForeign ? '入账金额请按银行水单填写。' : '入账本币金额请按银行水单填写。');
      const eligibleIds = sellingCny ? new Set<string>() : eligibleReceiptIdsFor(from.id, form.date);
      const visibleLinks: Links = {};
      for (const [id, val] of Object.entries(links)) if (eligibleIds.has(id)) visibleLinks[id] = val;
      const { rows, error } = sellingCny ? { rows: [], error: undefined } : linkRows(visibleLinks); if (error) return setLocal(error);
      const sellMinor = parseMoneyMinor(form.amount);
      if (sellMinor === null || linkTotalMinor(rows) > sellMinor) return setLocal('对应到账的分配合计不能超过卖出原币金额。');
      const perReceiptErr = receiptLimitError(state, rows);
      if (perReceiptErr) return setLocal(perReceiptErr);
      const validLockId = lockMatches(form.lockId, from, to, form.date) ? form.lockId : '';
      if (validLockId) {
        const lockRec = (state.fxRecords || []).find(r => r.id === validLockId && r.kind === 'lock' && !r.reversed);
        if (lockRec) {
          const lockRemainingMinor = mistMoneyMinor(mistFxLockUsage(state, lockRec.id).remaining);
          if (sellMinor > lockRemainingMinor) return setLocal('卖出原币金额不能超过所选锁汇合同的剩余可交割额度。');
          const localMinor = parseMoneyMinor(form.localAmount);
          if (localMinor !== null) {
            let expectedLockedMinor: number | null = null;
            try {
              expectedLockedMinor = mistFxLocalMinor(sellMinor, lockRec.rate);
            } catch {
              expectedLockedMinor = null;
            }
            if (expectedLockedMinor !== null && Math.abs(localMinor - expectedLockedMinor) > 1 && !form.note.trim()) {
              return setLocal('实际入账金额与锁定汇率折算金额存在差异，请在备注中写明原因。');
            }
          }
        }
      }
      setLocal('');
      unsaved.release();
      void execute(
        { type: 'finance.fx.settle', payload: { date: form.date, fromAccountId: from.id, toAccountId: to.id, amount: Number(form.amount), localAmount: Number(form.localAmount), ref: form.ref, note: form.note, ...(validLockId ? { lockId: validLockId } : {}), ...(rows.length ? { receipts: rows.map(({ receiptId, amount }) => ({ receiptId, amount })) } : {}) } },
        () => { toast('结汇已登记，两个账户余额已更新'); onClose(); },
        () => { unsaved.restore(); },
      );
      return;
    }
    const cur = form.currency.trim().toUpperCase(), localCur = form.localCurrency.trim().toUpperCase();
    if (!form.bankName.trim()) return setLocal('请填写锁汇银行。');
    if (!cur || !localCur || cur === localCur) return setLocal('原币币种与本币币种不能相同。');
    if (!/^\d{1,6}(\.\d{1,6})?$/.test(form.rate.trim()) || !(Number(form.rate) > 0)) return setLocal('锁定汇率请按合同填写，最多 6 位小数。');
    if (!form.settleBy || !isCalendarDay(form.settleBy.trim())) return setLocal('请填写有效的交割截止日。');
    if (form.date && form.settleBy.trim() < form.date.trim()) return setLocal('交割截止日不能早于锁汇日期。');
    setLocal('');
    unsaved.release();
    void execute(
      { type: 'finance.fx.lock', payload: { date: form.date, bankName: form.bankName, currency: cur, amount: Number(form.amount), rate: form.rate.trim(), localCurrency: localCur, settleBy: form.settleBy, ref: form.ref, note: form.note } },
      () => { toast('锁汇已登记'); onClose(); },
      () => { unsaved.restore(); },
    );
  };
  const message = local || failure, accountOptions = (pick: (a: MistBankAccount) => boolean) => [{ value: '', label: '请选择账户' }, ...accounts.filter(a => !a.closed && (!form.date || !a.openingDate || a.openingDate <= form.date) && pick(a)).map(a => ({ value: a.id, label: `${a.code} · ${a.currency} · ${accountLabel(a)}`, preserveLabel: true }))];
  const sellAmountLabel = sellingCny
    ? (from ? ui`卖出金额（${from.currency}）` : uiText('卖出金额'))
    : (from ? ui`卖出原币金额（${from.currency}）` : uiText('卖出原币金额'));
  const sellAmountAria = uiText(sellingCny ? '卖出金额' : '卖出原币金额');
  const buyAmountLabel = sellingCny || toForeign
    ? (to ? ui`入账金额（${to.currency}）` : uiText('入账金额'))
    : (to ? ui`入账本币金额（${to.currency}）` : uiText('入账本币金额'));
  const buyAmountAria = uiText(sellingCny || toForeign ? '入账金额' : '入账本币金额');
  return <>
    <Dialog open onClose={requestClose} width={680} title={uiText(settle ? '登记结汇' : '登记锁汇')}
      footer={<><Button disabled={inFlight} onClick={requestClose}>{uiText(pending ? "关闭" : "取消")}</Button><Button variant="primary" loading={inFlight} disabled={busy || !canWrite} onClick={submit}>{uiText(settle ? '保存结汇' : '保存锁汇')}</Button></>}>
      <div className="mist-col">
        {message && <Banner tone="bad" title={uiText("还不能保存")}>{uiText(message)}</Banner>}
        {!canWrite && <Banner tone="warn" title={uiText("只读")}>{uiText(settle ? "需要付款凭证权限才能登记。" : "需要锁汇权限才能登记。")}</Banner>}
        <fieldset className="mist-form-lock mist-col" disabled={busy || !canWrite}>
        <FormGrid>
          <Field label={uiText(settle ? '结汇日期' : '锁汇日期')} required><TextInput aria-label={uiText(settle ? '结汇日期' : '锁汇日期')} disabled={busy || !canWrite} type="date" value={form.date} onChange={handleDateChange} /></Field>
          <Field label={uiText(settle ? '银行水单号' : '锁汇合同号')} required><TextInput aria-label={uiText(settle ? '银行水单号' : '锁汇合同号')} disabled={busy || !canWrite} value={form.ref} onChange={set('ref')} /></Field>
          {settle ? <>
            <Field label={uiText(sellingCny ? '卖出账户（人民币）' : '卖出账户（原币）')} required><Select aria-label={uiText("卖出账户")} disabled={busy || !canWrite} value={form.fromAccountId} options={accountOptions(() => true)} onChange={handleFromAccountChange} /></Field>
            <Field label={uiText(sellingCny || toForeign ? '入账账户（外币）' : '入账账户（本币）')} required><Select aria-label={uiText("入账账户")} disabled={busy || !canWrite} value={form.toAccountId} options={accountOptions(a => !from || a.currency !== from.currency)} onChange={handleToAccountChange} /></Field>
            <Field label={sellAmountLabel} required><TextInput aria-label={sellAmountAria} disabled={busy || !canWrite} type="number" min="0.01" step="0.01" value={form.amount} onChange={set('amount')} /></Field>
            <Field label={buyAmountLabel} required hint={derived ? ui`成交汇率 ${derived}` : undefined}><TextInput aria-label={buyAmountAria} disabled={busy || !canWrite} type="number" min="0.01" step="0.01" value={form.localAmount} onChange={set('localAmount')} /></Field>
            <Field label={uiText("交割锁汇合同")}><Select aria-label={uiText("交割锁汇合同")} disabled={busy || !canWrite} value={form.lockId} options={[{ value: '', label: '不对应锁汇（即期结汇）' }, ...locks.map(({ r, left }) => ({ value: r.id, label: `${r.code} · ${r.ref} · @${r.rate} · ${ui`剩余 ${bankMoney(left, r.currency)}`}`, preserveLabel: true }))]} onChange={set('lockId')} /></Field>
          </> : <>
            <Field label={uiText("锁汇银行")} required><OptionInput ariaLabel="锁汇银行" disabled={busy || !canWrite} options={BANKS} value={form.bankName} onChange={bankName => setForm({ ...form, bankName })} /></Field>
            <Field label={uiText("原币币种")} required><OptionInput ariaLabel="原币币种" disabled={busy || !canWrite} strict options={CURRENCIES.filter(option => option.value !== 'CNY')} value={form.currency} onChange={currency => setForm({ ...form, currency })} /></Field>
            <Field label={uiText("原币金额")} required><TextInput aria-label={uiText("原币金额")} disabled={busy || !canWrite} type="number" min="0.01" step="0.01" value={form.amount} onChange={set('amount')} /></Field>
            <Field label={uiText("锁定汇率")} required hint={uiText("1 单位原币兑本币，按合同填写")}><TextInput aria-label={uiText("锁定汇率")} disabled={busy || !canWrite} inputMode="decimal" value={form.rate} onChange={set('rate')} /></Field>
            <Field label={uiText("本币币种")} required><OptionInput ariaLabel="本币币种" disabled={busy || !canWrite} strict options={CURRENCIES} value={form.localCurrency} onChange={localCurrency => setForm({ ...form, localCurrency })} /></Field>
            <Field label={uiText("交割截止日")} required><TextInput aria-label={uiText("交割截止日")} disabled={busy || !canWrite} type="date" value={form.settleBy} onChange={set('settleBy')} /></Field>
          </>}
          <Field label={uiText("备注")} full><TextInput aria-label={uiText("备注")} disabled={busy || !canWrite} value={form.note} onChange={set('note')} /></Field>
        </FormGrid>
        {settle && !sellingCny && <ReceiptLinksField state={state} accountId={form.fromAccountId} date={form.date} value={links} disabled={busy || !canWrite} onChange={handleLinksChange} />}
        </fieldset>
      </div>
    </Dialog>
    {unsaved.dialog}
  </>;
}

/** 结汇未分配到到账的原币金额（按分）。 */
const safeMinor = (amount: number) => Number.isFinite(amount) ? Math.round(amount * 100) : 0;
export const fxUnallocatedMinor = (r: MistFxRecord) => safeMinor(r.amount) - (r.receipts || []).reduce((n, l) => n + safeMinor(l.amount), 0);
type Links = Record<string, string>;
/** 选择本次结汇对应的到账：只列归属卖出账户、不晚于结汇日、仍有未结汇余额的到账。 */
function ReceiptLinksField({ state, accountId, date, value, disabled, onChange }: { state: MistState; accountId: string; date: string; value: Links; disabled?: boolean; onChange: (next: Links) => void }) {
  const session = useMistSession();
  const ws = useMistWorkspace();
  const claimsHidden = Boolean(ws?.workspace?.access?.hidden?.some(s => s.key === 'claims')) || (!!session && typeof session.hasPermission === 'function' && !session.hasPermission('aftersales:read'));
  const canShowPayer = !claimsHidden && (!session || typeof session.hasPermission !== 'function' || (session.hasPermission('relations:read') && session.hasPermission('suppliers:read')));
  const rows = (state.receipts || []).filter(r => r.accountId === accountId && r.date <= date).map(r => ({ r, left: Math.round(r.amount * 100) - mistReceiptSettledMinor(state, r.id) })).filter(x => x.left > 0).sort((a, b) => a.r.date.localeCompare(b.r.date) || a.r.code.localeCompare(b.r.code));
  if (!accountId) return null;
  if (!rows.length) return <p className="mist-note">{uiText("卖出账户在结汇日前没有未结汇的到账；本次结汇将记为“未对应到账”，报表不计入任何订单。")}</p>;
  return <div className="mist-col" style={{ gap: 6 }}>
    <b>{uiText("对应到账")}</b>
    {rows.map(({ r, left }) => <div key={r.id} className="mist-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
      <span><span className="mist-mono">{r.code}</span> {canShowPayer ? r.payer : (r.payer ? uiText('已隐藏') : '')} · {r.date}{uiText(" · 未结汇 ")}{bankMoney(left / 100, r.currency)}</span>
      <span className="mist-row"><Button size="sm" variant="quiet" disabled={disabled} onClick={() => onChange({ ...value, [r.id]: (left / 100).toFixed(2) })}>{uiText("全额")}</Button><TextInput aria-label={ui`${r.code} 分配金额`} disabled={disabled} type="number" min="0.01" step="0.01" style={{ width: 120 }} value={value[r.id] || ''} onChange={e => onChange({ ...value, [r.id]: e.target.value })} /></span>
    </div>)}
  </div>;
}
/** 已填写的分配行；金额格式不对返回错误文字。 */
function linkRows(value: Links): { rows: Array<{ receiptId: string; amount: number; minor: number }>; error?: string } {
  const rows: Array<{ receiptId: string; amount: number; minor: number }> = [];
  for (const [receiptId, v] of Object.entries(value)) {
    if (!v.trim()) continue;
    const minor = parseMoneyMinor(v);
    if (minor === null || minor <= 0) return { rows, error: '分配金额请填正数，最多两位小数。' };
    rows.push({ receiptId, amount: minor / 100, minor });
  }
  return { rows };
}
const linkTotalMinor = (rows: Array<{ minor: number }>) => rows.reduce((n, r) => n + r.minor, 0);
function receiptLimitError(state: MistState, rows: Array<{ receiptId: string; minor: number }>): string | undefined {
  for (const row of rows) {
    const receipt = (state.receipts || []).find(r => r.id === row.receiptId);
    if (!receipt) return '所选到账流水已不可用，请刷新核对。';
    let receiptAmountMinor: number;
    try {
      receiptAmountMinor = mistMoneyMinor(receipt.amount);
    } catch {
      return `到账 ${receipt.code} 金额异常，请刷新核对。`;
    }
    const receiptLeftMinor = receiptAmountMinor - mistReceiptSettledMinor(state, receipt.id);
    if (row.minor > receiptLeftMinor) {
      return `到账 ${receipt.code} 分配金额不能超过未结汇余额 ${bankMoney(Math.max(0, receiptLeftMinor) / 100, receipt.currency)}。`;
    }
  }
  return undefined;
}

/** 为已登记的结汇补登对应到账（只追加，合计不超过卖出金额）。 */
export function FxAllocateDialog({ state, record, onClose }: { state: MistState; record: MistFxRecord; onClose: () => void }) {
  const { execute, busy, inFlight, pending, failure, canWrite } = useBankAccountCommand(onClose), toast = useToast();
  const [links, setLinks] = React.useState<Links>({}), [local, setLocal] = React.useState(''), left = fxUnallocatedMinor(record);
  const dirty = canWrite && !pending && normalizedLinks(links).length > 0;
  const unsaved = useUnsavedGuard({ dirty });
  const prevCanWriteRef = React.useRef(canWrite);
  React.useEffect(() => {
    if (inFlight) return;
    const hadPerm = prevCanWriteRef.current;
    prevCanWriteRef.current = canWrite;
    if (hadPerm && !canWrite) {
      unsaved.release();
      onClose();
    }
  }, [canWrite, inFlight, onClose]);
  const requestClose = () => { if (!inFlight) unsaved.guard(onClose); };
  const submit = () => {
    const { rows, error } = linkRows(links); if (error) return setLocal(error);
    if (!rows.length) return setLocal('请至少填写一笔到账的分配金额。');
    if (linkTotalMinor(rows) > left) return setLocal(ui`分配合计不能超过未对应金额 ${bankMoney(left / 100, record.currency)}。`);
    const perReceiptErr = receiptLimitError(state, rows);
    if (perReceiptErr) return setLocal(perReceiptErr);
    setLocal('');
    unsaved.release();
    void execute({ type: 'finance.fx.allocate', payload: { id: record.id, receipts: rows.map(({ receiptId, amount }) => ({ receiptId, amount })) } }, () => { toast(ui`${record.code} 已补登对应到账`); onClose(); }, () => unsaved.restore());
  };
  return <><Dialog open onClose={requestClose} width={680} title={uiText("补登对应到账")} description={ui`${record.code} · ${record.date} · 卖出 ${bankMoney(record.amount, record.currency)} @${record.rate}；未对应到账 ${bankMoney(left / 100, record.currency)}。`} preserveDescription
    footer={<><Button disabled={inFlight} onClick={requestClose}>{uiText(pending ? "关闭" : "取消")}</Button><Button variant="primary" loading={inFlight} disabled={busy || !canWrite} onClick={submit}>{uiText("保存")}</Button></>}>
    <div className="mist-col">
      {(local || failure) && <Banner tone="bad" title={uiText("还不能保存")}>{uiText(local || failure)}</Banner>}
      <ReceiptLinksField state={state} accountId={record.fromAccountId || ''} date={record.date} value={links} disabled={busy || !canWrite} onChange={setLinks} />
    </div>
  </Dialog>{unsaved.dialog}</>;
}

export function FxReverseDialog({ record, onClose }: { record: MistFxRecord; onClose: () => void }) {
  const { execute, busy, inFlight, pending, failure, canWrite } = useBankAccountCommand(onClose), toast = useToast();
  const [reason, setReason] = React.useState(''), [local, setLocal] = React.useState('');
  const dirty = canWrite && !pending && reason.trim() !== '';
  const unsaved = useUnsavedGuard({ dirty });
  const prevCanWriteRef = React.useRef(canWrite);
  React.useEffect(() => {
    if (inFlight) return;
    const hadPerm = prevCanWriteRef.current;
    prevCanWriteRef.current = canWrite;
    if (hadPerm && !canWrite) {
      unsaved.release();
      onClose();
    }
  }, [canWrite, inFlight, onClose]);
  const requestClose = () => { if (!inFlight) unsaved.guard(onClose); };
  const submit = () => {
    if (!reason.trim()) return setLocal('请填写冲回原因。');
    setLocal('');
    unsaved.release();
    void execute({ type: 'finance.fx.reverse', payload: { id: record.id, reason } }, () => { toast(ui`${record.code} 已冲回，原记录保留`); onClose(); }, () => unsaved.restore());
  };
  return <><Dialog open onClose={requestClose} width={520} title={uiText(record.kind === 'lock' ? '冲回锁汇' : '冲回结汇')} description={ui`${record.code} · ${record.ref} · ${bankMoney(record.amount, record.currency)} → ${bankMoney(record.localAmount, record.localCurrency)}`} preserveDescription
    footer={<><Button disabled={inFlight} onClick={requestClose}>{uiText(pending ? "关闭" : "取消")}</Button><Button variant="primary" loading={inFlight} disabled={busy || !canWrite} onClick={submit}>{uiText("确认冲回")}</Button></>}>
    <div className="mist-col">
      {(local || failure) && <Banner tone="bad" title={uiText("还不能冲回")}>{uiText(local || failure)}</Banner>}
      <fieldset className="mist-form-lock" disabled={busy || !canWrite}><Field label={uiText("冲回原因")} required><TextInput aria-label={uiText("冲回原因")} disabled={busy || !canWrite} value={reason} onChange={e => setReason(e.target.value)} /></Field></fieldset>
    </div>
  </Dialog>{unsaved.dialog}</>;
}

/** 月末汇率（报表暂估用）：每月每币种一条，依据必填；登错作废后重登。报表“月末暂估”口径取不晚于所选月份的最新一期。 */
export function FxPeriodRatesCard() {
  const locale = useInterfaceLanguage();
  const { state, workspace, run, loading, saving, pending, pendingCreate, getLiveRevision } = useMistWorkspace(), session = useMistSession();
  const scope: ScopeParts = {
    sessionKey: session.sessionKey ?? '',
    userId: session.user?.id != null ? String(session.user.id) : '',
    workspaceId: workspace?.id ?? '',
  };
  const scopeKey = `${session.sessionKey ?? session.user?.id ?? ''}\0${workspace?.id ?? ''}`;
  const isRowScoped = Array.isArray(workspace?.access?.manageableCustomerIds);
  const canWrite = session.hasPermission(MIST_FINANCE_SCOPES.voucher) && !isRowScoped, busy = loading || saving || !!pending || !!pendingCreate;
  const [spec, setSpec] = React.useState<ModuleEditorSpec | null>(null);
  const revLock = useLockedRevision(scope, workspace?.revision, () => setSpec(null), getLiveRevision);
  React.useEffect(() => {
    if (!canWrite && !saving && spec) setSpec(null);
  }, [canWrite, saving, spec]);
  const rows = [...readFxPeriodRates(state || {})].sort((a, b) => Number(!!a.voided) - Number(!!b.voided) || b.month.localeCompare(a.month) || a.currency.localeCompare(b.currency));
  const { page, pages, setPage, start, end } = useTablePagination(rows.length, scopeKey);
  const currencies = [...new Set([...(state?.orders || []).map(o => o.currency), ...(state?.bankAccounts || []).map(a => a.currency)])].filter(c => c && c !== 'CNY').sort();
  const lastMonth = fxPrevMonth(platformBusinessDate(businessNow()).slice(0, 7));
  const addSpec = (openedRevision: { current: number | undefined }): ModuleEditorSpec => ({ title: '登记月末汇率', submitLabel: '登记', description: '每月每币种一条。',
    fields: [{ key: 'month', label: '月份', type: 'month', required: true }, { key: 'currency', label: '币种', type: 'select', required: true, options: (currencies.length ? currencies : ['USD', 'EUR']).map(c => ({ value: c, label: c })) },
      { key: 'rate', label: '汇率（1 单位外币兑人民币）', type: 'text', required: true, hint: '最多 6 位小数，如 7.1234' }, { key: 'source', label: '依据', type: 'choice', options: FX_RATE_SOURCES, required: true }],
    initialValues: { month: lastMonth, currency: currencies[0] || 'USD', rate: '', source: '' },
    submit: v => {
      const rate = String(v.rate || '').trim();
      if (!/^\d{1,6}(\.\d{1,6})?$/.test(rate) || !(Number(rate) > 0)) {
        throw new Error('月末汇率须为大于 0 的有效数字，最多 6 位小数');
      }
      return revLock.runLocked(run, { type: 'fxrate.period.save', payload: { month: String(v.month || ''), currency: String(v.currency || ''), rate, source: String(v.source || '') } }, openedRevision, getLiveRevision);
    } });
  const voidSpec = (r: FxPeriodRate, openedRevision: { current: number | undefined }): ModuleEditorSpec => ({ title: `作废 ${r.month} ${r.currency} 月末汇率`, submitLabel: '作废此条', description: '作废后保留记录，可重新登记正确汇率。', fields: [{ key: 'reason', label: '作废原因', type: 'textarea', required: true }], initialValues: { reason: '' },
    submit: v => revLock.runLocked(run, { type: 'fxrate.period.void', payload: { id: r.id, reason: String(v.reason || '') } }, openedRevision, getLiveRevision) });
  // 市场参考不参与记账；这里只把两侧摆在一起，偏离超过阈值时提示，由财务决定是否作废重登。
  const market = useMarketQuotes();
  const deviations = fxRateDeviations(state || {}, market?.fx).filter(d => d.exceeded);
  const deviationText = (d: typeof deviations[number]) => ui`${d.currency}：登记 ${d.month} ${d.registered}（${uiText(d.registeredSource)}），中行现汇买入价 ${d.reference}（${safeBusinessDate(d.publishedAt)} 发布），登记值${uiText(d.deviation > 0 ? '偏高' : '偏低')} ${(Math.abs(d.deviation) * 100).toFixed(2)}%`;
  return <Card>
    <CardHeader title={ui`月末汇率 · ${rows.filter(r => !r.voided).length}`} tools={canWrite ? <Button size="sm" disabled={busy} data-ai-guide="finance.fx-period-rate" data-ai-guide-label={uiText("登记月末汇率")} data-ai-sensitive="false" onClick={() => setSpec(addSpec({ current: revLock.captureRevision() }))}>{uiText("登记月末汇率")}</Button> : undefined} />
    {deviations.length > 0 && <div className="mist-card-body mist-col"><Banner tone="warn" title={uiText(`与市场参考偏离超过 ${FX_DEVIATION_THRESHOLD * 100}%`)}>{deviations.map(deviationText).join(locale === 'en-US' ? '; ' : '；')}</Banner></div>}
    <DataTable ariaLabel={uiText("月末汇率")} rows={rows.slice(start, end)} rowKey={r => r.id} loading={loading} columns={[
      { key: 'month', header: '月份', width: '100px', render: r => r.month },
      { key: 'currency', header: '币种', width: '72px', render: r => r.currency },
      { key: 'rate', header: '汇率', width: '110px', align: 'right', render: r => <span className="mist-num">{r.rate}</span> },
      { key: 'source', header: '依据', width: 'minmax(160px,2fr)', hideOnMobile: true, render: r => <div className="mist-col" style={{ gap: 2 }}><span>{uiText(r.source)}</span><small className="mist-muted">{r.actor} · {safeBusinessDate(r.createdAt)}{r.voided ? <> · {uiText('作废：')}{locale === 'en-US' ? ' ' : ''}{r.voided.reason}</> : null}</small></div> },
      { key: 'act', header: '', width: '90px', align: 'right', render: r => r.voided ? <Pill tone="neutral">{uiText("已作废")}</Pill> : canWrite ? <Button size="sm" disabled={busy} onClick={() => setSpec(voidSpec(r, { current: revLock.captureRevision() }))}>{uiText("作废此条")}</Button> : null },
    ]} empty={<EmptyState title={uiText("还没有月末汇率")} compact />} footer={pages > 1 ? <Pagination page={page} pages={pages} onChange={setPage} /> : undefined} />
    <ModuleEditorDialog spec={spec} onClose={() => setSpec(null)} />
  </Card>;
}

const cny = (v: number) => Number.isFinite(v) ? (v < 0 ? '−' : '') + '¥' + Math.abs(v).toLocaleString(interfaceLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
const gain = (v: number) => !Number.isFinite(v) ? <span className="mist-num">—</span> : <span className="mist-num" style={{ color: v > 0 ? 'var(--mist-ok-ink)' : v < 0 ? 'var(--mist-bad)' : undefined }}>{v > 0 ? `${uiText('收益')} ` : v < 0 ? `${uiText('损失')} ` : ''}{cny(Math.abs(v))}</span>;
export type RevalLineVisibility = {
  canReadCustomers?: boolean;
  canReadSuppliers?: boolean;
  claimsHidden?: boolean;
  payablesHidden?: boolean;
};
export function maskRevalLineRef(
  line: Pick<FxRevalLine, 'kind' | 'ref'>,
  vis: RevalLineVisibility = {},
): string {
  const canReadCustomers = vis.canReadCustomers !== false;
  const canReadSuppliers = vis.canReadSuppliers !== false;
  const claimsHidden = vis.claimsHidden === true;
  const payablesHidden = vis.payablesHidden === true;
  const shouldMask = line.kind === 'receivable'
    ? !canReadCustomers
    : (line.kind === 'payable' || line.kind === 'supplierUnapplied')
      ? (!canReadSuppliers || payablesHidden)
      : line.kind === 'unapplied'
        ? (!canReadCustomers || !canReadSuppliers || claimsHidden)
        : false;
  if (!shouldMask || !line.ref) return line.ref;
  const sepIdx = line.ref.indexOf(' · ');
  return sepIdx >= 0 ? `${line.ref.slice(0, sepIdx)} · ${uiText('已隐藏')}` : uiText('已隐藏');
}
function RevalLinesTable({ lines, label, emptyTitle = '没有外币项目', scopeKey = '', filterKey = '', visibility }: { lines: FxRevalLine[]; label: string; emptyTitle?: string; scopeKey?: string; filterKey?: string; visibility?: RevalLineVisibility }) {
  const visibleLines = visibility?.payablesHidden
    ? lines.filter(l => l.kind !== 'payable' && l.kind !== 'supplierUnapplied')
    : lines;
  const { page, pages, setPage, start, end } = useTablePagination(visibleLines.length, JSON.stringify([scopeKey, filterKey]));
  const pagedLines = visibleLines.slice(start, end);
  return <div data-report-results><DataTable ariaLabel={uiText(label)} rows={pagedLines} rowKey={l => l.kind + l.refId} minWidth={1088} columns={[
    { key: 'kind', header: '项目', width: '110px', render: l => uiText(FX_REVAL_KIND_LABEL[l.kind]) },
    { key: 'ref', header: '对象', width: 'minmax(160px,2fr)', preserveCell: true, render: l => maskRevalLineRef(l, visibility) },
    { key: 'amount', header: '外币余额', width: '130px', align: 'right', render: l => <span className="mist-num">{l.currency} {Number.isFinite(l.amount) ? l.amount.toLocaleString('en-US', { minimumFractionDigits: 2 }) : '—'}</span> },
    { key: 'rate', header: '记账 → 月末', width: '150px', align: 'right', render: l => <span className="mist-num" title={uiText(l.kind === 'settlement' ? '结汇按记账汇率转出，与实际成交汇率之差为已实现损益' : '月初汇率入账，按月末汇率重估')}>{l.bookRate} → {l.closingRate}{uiText(l.kind === 'settlement' ? '（成交）' : '')}</span> },
    { key: 'book', header: '账面人民币', width: '130px', align: 'right', render: l => <span className="mist-num">{cny(l.bookCny)}</span> },
    { key: 'closing', header: '重估 / 实收', width: '130px', align: 'right', render: l => <span className="mist-num">{cny(l.closingCny)}</span> },
    { key: 'diff', header: '汇兑损益', width: '140px', align: 'right', render: l => gain(l.diff) },
  ]} empty={<EmptyState title={uiText(emptyTitle)} compact />} footer={pages > 1 ? <Pagination page={page} pages={pages} onChange={setPage} /> : undefined} /></div>;
}
function formatRevalBlocker(blocker: string, locale: string): string {
  const missingPrefix = '缺少汇率：';
  if (blocker.startsWith(missingPrefix)) {
    const items = blocker.slice(missingPrefix.length).split('、').map(item => uiText(item)).join(locale === 'en-US' ? ', ' : '、');
    return ui`缺少汇率：${items}`;
  }
  return uiText(blocker);
}

function safeFxRevaluationPreview(
  state: Parameters<typeof fxRevaluationPreview>[0],
  month: string,
  today: string,
): { view: ReturnType<typeof fxRevaluationPreview> | null; error: string } {
  try {
    return { view: fxRevaluationPreview(state, month, today), error: '' };
  } catch (err) {
    return {
      view: null,
      error: err instanceof Error && err.message.trim() ? err.message : '数据待核对',
    };
  }
}

/** 期末调汇：月初汇率记账、月末汇率重估外币银行存款 / 应收 / 待核销到账，当月结汇差额计已实现损益。 */
export function FxRevaluationCard() {
  const locale = useInterfaceLanguage();
  const { state, workspace, run, loading, saving, pending, pendingCreate, getLiveRevision } = useMistWorkspace(), session = useMistSession();
  const scope: ScopeParts = {
    sessionKey: session.sessionKey ?? '',
    userId: session.user?.id != null ? String(session.user.id) : '',
    workspaceId: workspace?.id ?? '',
  };
  const scopeKey = `${session.sessionKey ?? session.user?.id ?? ''}\0${workspace?.id ?? ''}`;
  const isRowScoped = Array.isArray(workspace?.access?.manageableCustomerIds);
  const canWrite = session.hasPermission(MIST_FINANCE_SCOPES.voucher) && !isRowScoped, busy = loading || saving || !!pending || !!pendingCreate;
  const revalVisibility: RevalLineVisibility = {
    canReadCustomers: session.hasPermission('relations:read'),
    canReadSuppliers: session.hasPermission('suppliers:read'),
    claimsHidden: !session.hasPermission('aftersales:read' as never) || Boolean(workspace?.access?.hidden?.some(s => s.key === 'claims')),
    payablesHidden: !session.hasPermission('invoices:read') || !session.hasPermission('vouchers:read') || Boolean(workspace?.access?.hidden?.some(s => s.key === 'payables')),
  };
  const hiddenCounterpartyNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, {
      canReadCustomers: revalVisibility.canReadCustomers !== false,
      canReadSuppliers: revalVisibility.canReadSuppliers !== false,
    }, hiddenSideContactData(state, revalVisibility.canReadCustomers !== false, revalVisibility.canReadSuppliers !== false).hiddenTerms) : []),
    [state, revalVisibility.canReadCustomers, revalVisibility.canReadSuppliers],
  );
  const maskRevalText = (raw?: string) => (
    raw && hiddenCounterpartyNames.length
      ? replaceHiddenCounterpartyNames(raw, hiddenCounterpartyNames, uiText('已隐藏'))
      : (raw || '')
  );
  const today = platformBusinessDate(businessNow()), curMonth = today.slice(0, 7), last = fxPrevMonth(curMonth);
  const [month, setMonth] = React.useState(last);
  const manualMonth = React.useRef(false);
  const previewState = React.useMemo(
    () => (state && revalVisibility.payablesHidden ? { ...state, payables: undefined } : state),
    [state, revalVisibility.payablesHidden],
  );
  React.useEffect(() => {
    if (manualMonth.current || !previewState || month !== last) return;
    const prevResult = safeFxRevaluationPreview(previewState, last, today);
    if (prevResult.view && prevResult.view.blockers.some(b => b.includes('没有外币余额或结汇'))) {
      const curResult = safeFxRevaluationPreview(previewState, curMonth, today);
      if (curResult.view && !curResult.view.blockers.some(b => b.includes('没有外币余额或结汇'))) setMonth(curMonth);
    }
  }, [previewState, last, curMonth, today, month]);
  const [spec, setSpec] = React.useState<ModuleEditorSpec | null>(null);
  const [detail, setDetail] = React.useState<FxRevaluation | null>(null);
  const revLock = useLockedRevision(scope, workspace?.revision, () => {
    setSpec(null);
    setDetail(null);
    manualMonth.current = false;
    setMonth(last);
  }, getLiveRevision);
  React.useEffect(() => {
    if (!canWrite && !saving && spec) setSpec(null);
  }, [canWrite, saving, spec]);
  const months = Array.from({ length: 12 }, (_, i) => { let m = curMonth; for (let k = 0; k < i; k++) m = fxPrevMonth(m); return m; });
  const previewResult = previewState ? safeFxRevaluationPreview(previewState, month, today) : { view: null, error: '' };
  const view = previewResult.view;
  const previewError = previewResult.error;
  const history = [...readFxRevaluations(state || {})].sort((a, b) => Number(!!a.voided) - Number(!!b.voided) || b.month.localeCompare(a.month));
  const historyHasHiddenPayables = (r: FxRevaluation) => Boolean(revalVisibility.payablesHidden && r.lines.some(l => l.kind === 'payable' || l.kind === 'supplierUnapplied'));
  const historyPagination = useTablePagination(history.length, scopeKey);
  const postSpec = (currentView: NonNullable<typeof view>, openedRevision: { current: number | undefined }): ModuleEditorSpec => ({ title: `登记 ${month} 期末调汇`, submitLabel: '登记', description: `按 ${currentView.monthEnd} 账面余额冻结明细：未实现 ${cny(currentView.unrealized)}、结汇已实现 ${cny(currentView.realized)}，合计 ${cny(currentView.total)}（正数为收益）。登记后作为外部账务期末调汇凭证依据；有误可作废重登。`,
    fields: [{ key: 'note', label: '备注', type: 'textarea' }], initialValues: { note: '' }, submit: v => revLock.runLocked(run, { type: 'fxrate.reval.post', payload: { month, note: String(v.note || '') } }, openedRevision, getLiveRevision) });
  const voidSpec = (r: FxRevaluation, openedRevision: { current: number | undefined }): ModuleEditorSpec => ({ title: `作废 ${r.month} 期末调汇`, submitLabel: '作废此条', description: '作废后保留记录，可重新登记；须从最近一期倒着作废。', fields: [{ key: 'reason', label: '作废原因', type: 'textarea', required: true }], initialValues: { reason: '' },
    submit: v => revLock.runLocked(run, { type: 'fxrate.reval.void', payload: { id: r.id, reason: String(v.reason || '') } }, openedRevision, getLiveRevision) });
  const blockerText = view && view.blockers.length > 0 ? view.blockers.map(b => formatRevalBlocker(b, locale)).join(locale === 'en-US' ? '; ' : '；') : '';
  return <Card>
    <CardHeader title={uiText("期末调汇 · 汇兑损益")} tools={<span className="mist-row">
      <Select aria-label={uiText("调汇月份")} value={month} onChange={e => { manualMonth.current = true; setMonth(e.target.value); }} options={months.map(m => ({ value: m, label: m }))} />
      {canWrite && <Button size="sm" disabled={busy || revalVisibility.payablesHidden || !!previewError || !view || view.blockers.length > 0} title={revalVisibility.payablesHidden ? uiText('需具备应付查看权限后方可登记期末调汇') : (previewError ? uiText(previewError) : (blockerText || undefined))} data-ai-guide="finance.fx-reval" data-ai-guide-label={uiText("登记期末调汇")} data-ai-sensitive="false" onClick={() => !revalVisibility.payablesHidden && !previewError && view && view.blockers.length === 0 && setSpec(postSpec(view, { current: revLock.captureRevision() }))}>{uiText("登记期末调汇")}</Button>}</span>} />
    <div className="mist-card-body mist-col">
      {previewError && <Banner variant="notice" tone="bad" title={uiText("数据待核对")}>{uiText(previewError)}</Banner>}
      {blockerText && <Banner variant="notice" tone="warn" title={uiText("暂不能登记")}>{blockerText}</Banner>}
      {view && view.currencies.length > 0 && <div className="mist-row" style={{ flexWrap: 'wrap', gap: 16 }}>{view.currencies.map(c => <span key={c.currency} className="mist-col" style={{ gap: 2 }}><b>{c.currency} · {c.bookRate} → {c.closingRate || uiText('缺月末汇率')}</b><small className="mist-muted">{uiText("未实现 ")}{cny(c.unrealized)}{uiText(" · 结汇 ")}{cny(c.realized)}{uiText(" · 合计 ")}{cny(c.total)}</small></span>)}</div>}
      {view && <RevalLinesTable lines={view.lines} label={ui`${month} 期末调汇预览`} scopeKey={scopeKey} filterKey={month} visibility={revalVisibility} emptyTitle={view.blockers.some(b => b.includes('缺少汇率')) ? '缺少汇率，暂无法试算外币项目' : '没有外币项目'} />}
      <span className="mist-note">{uiText("余额按月末截止：银行按流水日期，应收按开票日期、核销按到账日期计入；外币应付按发票日期、付款按付款日计入，合同预付款不重估。须按月连续登记。")}</span>
    </div>
    <DataTable ariaLabel={uiText("已登记期末调汇")} rows={history.slice(historyPagination.start, historyPagination.end)} rowKey={r => r.id} loading={loading} onRowClick={r => setDetail(r)} columns={[
      { key: 'code', header: '记录', width: 'minmax(140px,1fr)', render: r => <div className="mist-col" style={{ gap: 2 }}><span className="mist-num">{r.code} · {r.month}</span><small className="mist-muted">{r.actor} · {safeBusinessDate(r.createdAt)}{r.note ? <> · {maskRevalText(r.note)}</> : null}{r.voided ? <> · {uiText('作废：')}{locale === 'en-US' ? ' ' : ''}{maskRevalText(r.voided.reason)}</> : null}</small></div> },
      { key: 'unrealized', header: '未实现', width: '140px', align: 'right', render: r => historyHasHiddenPayables(r) ? <span className="mist-muted">{uiText('部分可见')}</span> : gain(r.unrealized) },
      { key: 'realized', header: '结汇已实现', width: '140px', align: 'right', hideOnMobile: true, render: r => gain(r.realized) },
      { key: 'total', header: '合计', width: '140px', align: 'right', render: r => historyHasHiddenPayables(r) ? <span className="mist-muted">{uiText('部分可见')}</span> : gain(r.total) },
      { key: 'act', header: '', width: '90px', align: 'right', render: r => r.voided ? <Pill tone="neutral">{uiText("已作废")}</Pill> : canWrite ? <Button size="sm" disabled={busy} onClick={e => { e.stopPropagation(); setSpec(voidSpec(r, { current: revLock.captureRevision() })); }}>{uiText("作废此条")}</Button> : null },
    ]} empty={<EmptyState title={uiText("还没有登记期末调汇")} compact />} footer={historyPagination.pages > 1 ? <Pagination page={historyPagination.page} pages={historyPagination.pages} onChange={historyPagination.setPage} /> : undefined} />
    {detail && <Dialog open onClose={() => setDetail(null)} width={1180} title={ui`${detail.code} · ${detail.month} 期末调汇明细`} preserveTitle description={historyHasHiddenPayables(detail) ? ui`截至 ${detail.monthEnd}；登记时冻结，之后的流水变动不影响本记录。部分明细已隐藏。` : ui`截至 ${detail.monthEnd}；登记时冻结，之后的流水变动不影响本记录。合计 ${cny(detail.total)}。`} preserveDescription>
      <RevalLinesTable lines={detail.lines} label={uiText("期末调汇明细")} scopeKey={scopeKey} filterKey={detail.id} visibility={revalVisibility} />
    </Dialog>}
    <ModuleEditorDialog spec={spec} onClose={() => setSpec(null)} />
  </Card>;
}

/** 账户状态与销户 / 恢复：销户须余额为零、销户日后无流水（服务端校验）。 */
export function AccountStatusCell({ account, balance }: { account: MistBankAccount; balance: number }) {
  const { workspace, run, loading, saving, pending, pendingCreate, getLiveRevision } = useMistWorkspace(), session = useMistSession();
  const scope: ScopeParts = {
    sessionKey: session.sessionKey ?? '',
    userId: session.user?.id != null ? String(session.user.id) : '',
    workspaceId: workspace?.id ?? '',
  };
  const isRowScoped = Array.isArray(workspace?.access?.manageableCustomerIds);
  const canWrite = session.hasPermission(MIST_FINANCE_SCOPES.voucher) && !isRowScoped, busy = loading || saving || !!pending || !!pendingCreate;
  const canWriteRef = React.useRef(canWrite);
  canWriteRef.current = canWrite;
  const [spec, setSpec] = React.useState<ModuleEditorSpec | null>(null);
  const revLock = useLockedRevision(scope, workspace?.revision, () => setSpec(null), getLiveRevision);
  React.useEffect(() => {
    if (!canWrite && !saving && spec) setSpec(null);
  }, [canWrite, saving, spec]);
  const closeSpec = (openedRevision: { current: number | undefined }): ModuleEditorSpec => ({ title: `销户 ${account.code} · ${account.name}`, submitLabel: '销户', description: '须余额为零，销户日后无流水；销户后不再记入新流水、结汇或归属。',
    fields: [{ key: 'date', label: '销户日期', type: 'date', required: true }, { key: 'reason', label: '销户依据', type: 'textarea', required: true, hint: '如：中行销户回执编号' }], initialValues: { date: platformBusinessDate(businessNow()), reason: '' },
    submit: v => {
      if (!canWriteRef.current) throw new Error('当前账号没有银行账户维护权限');
      const closeDate = String(v.date || '').trim(), curDay = platformBusinessDate(businessNow());
      if (!isCalendarDay(closeDate) || closeDate > curDay) throw new Error('销户日期不能晚于今天');
      if (account.openingDate && isCalendarDay(account.openingDate) && closeDate < account.openingDate) throw new Error('销户日期不能早于账户期初日期');
      return revLock.runLocked(run, { type: 'finance.account.close', payload: { id: account.id, date: closeDate, reason: String(v.reason || '') } }, openedRevision, getLiveRevision);
    } });
  const reopenSpec = (openedRevision: { current: number | undefined }): ModuleEditorSpec => ({ title: `恢复 ${account.code}`, submitLabel: '恢复', description: `原销户日 ${account.closed?.date || ''}。仅在银行撤销销户或销户登记有误时恢复。`, fields: [{ key: 'reason', label: '恢复原因', type: 'textarea', required: true }], initialValues: { reason: '' },
    submit: v => {
      if (!canWriteRef.current) throw new Error('当前账号没有银行账户维护权限');
      return revLock.runLocked(run, { type: 'finance.account.reopen', payload: { id: account.id, reason: String(v.reason || '') } }, openedRevision, getLiveRevision);
    } });
  return <span className="mist-row" style={{ flexWrap: 'wrap' }} onClick={e => e.stopPropagation()}>
    {account.closed ? <Pill tone="neutral">{uiText("已销户 ")}{account.closed.date}</Pill> : <Pill tone="ok">{uiText("使用中")}</Pill>}
    {canWrite && (account.closed ? <Button size="sm" disabled={busy} onClick={() => setSpec(reopenSpec({ current: revLock.captureRevision() }))}>{uiText("恢复")}</Button> : <Button size="sm" disabled={busy || Math.round(balance * 100) !== 0} title={uiText(Math.round(balance * 100) ? '余额须为零才能销户' : undefined)} onClick={() => setSpec(closeSpec({ current: revLock.captureRevision() }))}>{uiText("销户")}</Button>)}
    <ModuleEditorDialog spec={spec} onClose={() => setSpec(null)} />
  </span>;
}

/** Month-end close: after bank, receivable and payable checks, finance closes the month; later changes need a reopen. */
export function PeriodCloseCard() {
  const locale = useInterfaceLanguage();
  const { state, workspace, run, loading, saving, pending, pendingCreate, getLiveRevision } = useMistWorkspace(), session = useMistSession();
  const scope: ScopeParts = {
    sessionKey: session.sessionKey ?? '',
    userId: session.user?.id != null ? String(session.user.id) : '',
    workspaceId: workspace?.id ?? '',
  };
  const isRowScoped = Array.isArray(workspace?.access?.manageableCustomerIds);
  const canClose = session.hasPermission(MIST_FINANCE_SCOPES.voucher) && !isRowScoped, canReopen = session.hasPermission('invoices:approve:writeoff' as never) && !isRowScoped, busy = loading || saving || !!pending || !!pendingCreate;
  const canCloseRef = React.useRef(canClose);
  canCloseRef.current = canClose;
  const canReopenRef = React.useRef(canReopen);
  canReopenRef.current = canReopen;
  const [spec, setSpec] = React.useState<ModuleEditorSpec | null>(null);
  const specModeRef = React.useRef<'close' | 'reopen' | null>(null);
  const revLock = useLockedRevision(scope, workspace?.revision, () => { specModeRef.current = null; setSpec(null); }, getLiveRevision);
  React.useEffect(() => {
    if (saving || !spec) return;
    if ((specModeRef.current === 'close' && !canClose) || (specModeRef.current === 'reopen' && !canReopen)) {
      specModeRef.current = null;
      setSpec(null);
    }
  }, [canClose, canReopen, saving, spec]);
  const rows = [...(state?.periodCloses || [])].sort((a, b) => b.month.localeCompare(a.month) || b.closedAt.localeCompare(a.closedAt));
  const latest = latestClosedMonth(state || {}), today = platformBusinessDate(businessNow()).slice(0, 7);
  const next = latest ? (() => { const [y, m] = latest.split('-').map(Number); return `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}`; })() : fxPrevMonth(today);
  const closeSpec = (openedRevision: { current: number | undefined }): ModuleEditorSpec => ({ title: latest ? `结账 ${next}` : '首次期末结账', submitLabel: '结账', description: latest ? `结账后 ${next} 及以前日期的到账、核销、付款、结汇、票据、费用、退税、期末调汇和月末汇率不能再补登或修改。` : '首次结账可选择任一已过去月份；结账后该月及以前日期的财务记录全部锁定。', fields: [...(!latest ? [{ key: 'month', label: '结账月份', type: 'month' as const, required: true }] : []), { key: 'note', label: '结账核对说明', type: 'textarea' as const, required: true }], initialValues: { ...(!latest ? { month: next } : {}), note: '' }, submit: v => {
    if (!canCloseRef.current) throw new Error('当前账号没有期末结账权限');
    const targetMonth = (latest ? next : String(v.month || next)).trim();
    const curMonth = platformBusinessDate(businessNow()).slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(targetMonth) || targetMonth >= curMonth) throw new Error('结账月份须早于当前月份');
    return revLock.runLocked(run, { type: 'finance.period.close', payload: { month: targetMonth, note: String(v.note ?? '') } }, openedRevision, getLiveRevision);
  } });
  const reopenSpec = (openedRevision: { current: number | undefined }): ModuleEditorSpec => ({ title: `反结账 ${latest}`, submitLabel: '反结账', submitVariant: 'danger', fields: [{ key: 'reason', label: '反结账原因', type: 'textarea', required: true }], initialValues: { reason: '' }, submit: v => {
    if (!canReopenRef.current) throw new Error('当前账号没有反结账权限');
    return revLock.runLocked(run, { type: 'finance.period.reopen', payload: { month: latest, reason: String(v.reason ?? '') } }, openedRevision, getLiveRevision);
  } });
  return <Card>
    <CardHeader title={uiText('期末结账')} tools={<span className="mist-row">{canReopen && latest && <Button size="sm" disabled={busy} data-ai-guide="finance.period-reopen" data-ai-guide-label={uiText('反结账')} data-ai-sensitive="false" onClick={() => { specModeRef.current = 'reopen'; setSpec(reopenSpec({ current: revLock.captureRevision() })); }}>{ui`反结账 ${latest}`}</Button>}{canClose && next < today && <Button size="sm" variant="primary" disabled={busy} data-ai-guide="finance.period-close" data-ai-guide-label={uiText('期末结账')} data-ai-sensitive="false" onClick={() => { specModeRef.current = 'close'; setSpec(closeSpec({ current: revLock.captureRevision() })); }}>{ui`结账 ${next}`}</Button>}</span>} />
    {rows.length ? <DataTable ariaLabel={uiText('结账记录')} rows={rows} rowKey={r => r.month + r.closedAt} density="comfy" columns={[
      { key: 'm', header: '月份', render: r => r.month },
      { key: 's', header: '状态', render: r => <Pill tone={r.reopened ? 'neutral' : 'ok'}>{uiText(r.reopened ? '已反结账' : '已结账')}</Pill> },
      { key: 'by', header: '结账人 / 日期', render: r => <span>{r.closedBy} · {safeBusinessDate(r.closedAt)}</span> },
      { key: 'n', header: '说明', render: r => {
        if (!r.reopened) return <span>{r.note}</span>;
        const isEn = locale === 'en-US';
        return <span>{r.note}{isEn ? '; ' : '；'}{uiText('反结账')}{isEn ? ': ' : '：'}{r.reopened.reason}{isEn ? ' (' : '（'}{r.reopened.actor}{isEn ? ')' : '）'}</span>;
      } },
    ]} /> : <EmptyState compact title={uiText('还没有结账月份')} />}
    <ModuleEditorDialog spec={spec} onClose={() => { specModeRef.current = null; setSpec(null); }} />
  </Card>;
}
