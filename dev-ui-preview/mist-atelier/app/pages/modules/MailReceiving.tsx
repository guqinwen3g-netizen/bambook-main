import React from 'react';
import { Banner, Button, Pill, Switch } from '../../../../../components/mist';
import { uiText, interfaceLocale, isEnglishCatalogueLoaded, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { requestMistAuthRecheck, useMistSession } from '../../runtime/auth';
import { mistApiRequest, useMistWorkspace } from '../../runtime/workspace';
import type { EmailAccount } from '../../../../../server/src/shared/mistEmail';
import type { MailReceivingPage, MailReceivingView } from '../../../../../server/src/shared/mistMailReceiving';
import { BUSINESS_TZ } from './pageKit';

type Plan = { accountId: string; enabled: boolean; version: number; sourceGeneration: number; requestId: string };
const empty = (): MailReceivingPage => ({ serviceAvailable: false, items: [] });
const labels: Record<MailReceivingView['state'], string> = { off: '已关闭', waiting: '等待收件', running: '收件中', retrying: '稍后重试', blocked: '需要重新开启' };
const time = (value: string) => new Date(value).toLocaleString(interfaceLocale(), { timeZone: BUSINESS_TZ, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const newRequestId = () => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).slice(0, 116);

export function useMailReceiving(accounts: EmailAccount[]) {
  const session = useMistSession(), { workspace } = useMistWorkspace();
  const workspaceId = workspace?.id, scope = session.sessionKey + ':' + (workspaceId ?? '');
  const signature = JSON.stringify(accounts.filter(a => !a.example).map(a => [a.id, a.ownerId, a.sourceGeneration, a.credentialSet]));
  const [page, setPage] = React.useState<MailReceivingPage>(empty), [error, setError] = React.useState('');
  const [pending, setPending] = React.useState<Plan | null>(null), [busy, setBusy] = React.useState(false);
  const busyRef = React.useRef(false);
  const live = React.useRef(scope), mounted = React.useRef(false), reads = React.useRef(0), writes = React.useRef(0);
  const readAbort = React.useRef<AbortController | null>(null), writeAbort = React.useRef<AbortController | null>(null), ensureAbort = React.useRef<AbortController | null>(null), pendingRef = React.useRef(pending);
  const readFailure = React.useRef(false);
  live.current = scope; pendingRef.current = pending;
  const fetchReceiving = React.useCallback(async (signal: AbortSignal): Promise<MailReceivingPage> => {
    const result = await mistApiRequest(`/api/mist/workspaces/${encodeURIComponent(workspaceId!)}/email/receiving`, { signal });
    if (!Array.isArray(result.items) || typeof result.serviceAvailable !== 'boolean') throw new Error('收件状态响应无效');
    return result;
  }, [workspaceId]);
  const load = React.useCallback(async (): Promise<MailReceivingPage | null> => {
    if (!workspaceId) return null;
    const serial = ++reads.current, abort = new AbortController(); readAbort.current?.abort(); readAbort.current = abort;
    try {
      const result = await fetchReceiving(abort.signal);
      if (!mounted.current || live.current !== scope || serial !== reads.current) return null;
      setPage(result);
      const plan = pendingRef.current;
      if (!plan && readFailure.current) { readFailure.current = false; setError(''); }
      if (plan && result.items.some((item: MailReceivingView) => item.accountId === plan.accountId && item.lastChangeId === plan.requestId)) { setPending(null); setError(''); }
      return result;
    } catch (failure) {
      if (Number((failure as { status?: unknown })?.status) === 401 && mounted.current && live.current === scope && !abort.signal.aborted) requestMistAuthRecheck();
      if (mounted.current && live.current === scope && serial === reads.current && !abort.signal.aborted) { readFailure.current = true; setError(failure instanceof Error ? failure.message : '收件状态读取失败'); }
      return null;
    }
  }, [scope, workspaceId, fetchReceiving]);
  React.useEffect(() => {
    mounted.current = true; busyRef.current = false; setPage(empty()); setPending(null); setBusy(false); setError(''); void load();
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') void load(); }, 15_000);
    return () => { mounted.current = false; reads.current++; writes.current++; clearInterval(timer); readAbort.current?.abort(); writeAbort.current?.abort(); ensureAbort.current?.abort(); };
  }, [load]);
  const prevSigScopeRef = React.useRef({ scope, signature });
  React.useEffect(() => {
    const prev = prevSigScopeRef.current;
    prevSigScopeRef.current = { scope, signature };
    if (prev.scope !== scope || prev.signature === signature) return;
    void load();
  }, [scope, signature, load]);
  const submit = async (plan: Plan): Promise<boolean> => {
    if (!workspaceId || busy || busyRef.current) return false;
    busyRef.current = true;
    const serial = ++writes.current, abort = new AbortController(); writeAbort.current = abort;
    readFailure.current = false; setPending(plan); setBusy(true); setError('');
    try {
      const result = await mistApiRequest(`/api/mist/workspaces/${encodeURIComponent(workspaceId)}/email/accounts/${encodeURIComponent(plan.accountId)}/receiving`, { method: 'PUT', signal: abort.signal, body: JSON.stringify({ enabled: plan.enabled, version: plan.version, sourceGeneration: plan.sourceGeneration, requestId: plan.requestId }) });
      if (result.item?.accountId !== plan.accountId || result.item?.lastChangeId !== plan.requestId) throw new Error('收件设置响应无效，请核对状态');
      if (!mounted.current || live.current !== scope || serial !== writes.current) return false;
      setPage(previous => ({ ...previous, items: [...previous.items.filter(item => item.accountId !== plan.accountId), result.item] }));
      setPending(null); void load();
      return true;
    } catch (failure) {
      const status = Number((failure as { status?: unknown })?.status);
      if (status === 401 && mounted.current && live.current === scope && !abort.signal.aborted) requestMistAuthRecheck();
      if (mounted.current && live.current === scope && serial === writes.current && !abort.signal.aborted) {
        const known = status >= 400 && status < 500 && status !== 408 && status !== 429;
        if (known) setPending(null);
        setError(known && failure instanceof Error ? failure.message : '自动收件设置结果待核对');
        void load();
      }
      return false;
    } finally { if (mounted.current && live.current === scope && serial === writes.current) { busyRef.current = false; setBusy(false); } }
  };
  /** 绑定新邮箱后用独立读取通道刷新列表拿到最新 version，避免被 signature 刷新或轮询 load() 中断。 */
  const ensureEnabled = async (account: Pick<EmailAccount, 'id' | 'displayName' | 'sourceGeneration'>): Promise<boolean> => {
    if (!workspaceId) return false;
    const abort = new AbortController();
    ensureAbort.current?.abort();
    ensureAbort.current = abort;
    let fresh: MailReceivingPage;
    try {
      fresh = await fetchReceiving(abort.signal);
    } catch (failure) {
      if (Number((failure as { status?: unknown })?.status) === 401 && mounted.current && live.current === scope && !abort.signal.aborted) requestMistAuthRecheck();
      return false;
    } finally {
      if (ensureAbort.current === abort) ensureAbort.current = null;
    }
    if (!mounted.current || live.current !== scope || abort.signal.aborted) return false;
    setPage(fresh);
    if (!fresh.serviceAvailable) return false;
    const item = fresh.items.find(r => r.accountId === account.id);
    if (!item || !item.canEnable) return false;
    if (item.enabled) return true;
    return submit({ accountId: account.id, enabled: true, version: item.version, sourceGeneration: account.sourceGeneration || 1, requestId: newRequestId() });
  };
  return { page, error, pending, busy, available: !!workspaceId, refresh: load, retry: () => pending && submit(pending), ensureEnabled,
    toggle: (account: EmailAccount, enabled: boolean) => { const item = page.items.find(r => r.accountId === account.id); if (item) void submit({ accountId: account.id, enabled, version: item.version, sourceGeneration: account.sourceGeneration || 1, requestId: newRequestId() }); } };
}

export function MailReceivingNotice({ control }: { control: ReturnType<typeof useMailReceiving> }) {
  useInterfaceLanguage();
  return control.error ? <Banner tone="warn" title={uiText(control.error)} preserveTitle actions={<><Button size="sm" disabled={control.busy} onClick={() => void control.refresh()}>{uiText('核对状态')}</Button>{control.pending && <Button size="sm" disabled={control.busy} data-ai-sensitive="true" onClick={() => void control.retry()}>{uiText('重试')}</Button>}</>} /> : null;
}
export function MailReceivingControl({ account, control, locked }: { account: EmailAccount; control: ReturnType<typeof useMailReceiving>; locked: boolean }) {
  const locale = useInterfaceLanguage();
  if (!control.available || account.example) return null;
  const row = control.page.items.find(r => r.accountId === account.id), pending = control.pending?.accountId === account.id;
  const disabled = locked || control.busy || !!control.pending || !row || (row.enabled ? !row.canDisable : !row.canEnable || !control.page.serviceAvailable);
  return <div className="mist-col" data-gap="sm">
    <div className="mist-row" data-wrap><span>{uiText('自动收件')}</span><Switch ariaLabel={account.displayName + ' ' + uiText('自动收件')} preserveAriaLabel data-ai-sensitive="true" checked={row?.enabled ?? false} disabled={disabled} onChange={enabled => control.toggle(account, enabled)} /><Pill tone={row?.state === 'blocked' || row?.state === 'retrying' ? 'warn' : 'neutral'}>{pending ? uiText('待核对') : !row ? uiText('正在读取') : !control.page.serviceAvailable ? uiText('收件服务未运行') : row.state === 'off' ? (locale === 'en-US' && isEnglishCatalogueLoaded() ? uiText('自动收件已关闭') : labels.off) : uiText(labels[row.state])}</Pill></div>
    {row?.lastSuccessAt && <span className="mist-note">{uiText('最近收件')} {time(row.lastSuccessAt)}{row.pending ? ` · ${uiText('待收取')} ${row.pending}` : ''}</span>}
    {row?.error && <span className="mist-note" data-tone="warn">{uiText(row.error.message)}</span>}
    {!account.credentialSet && <span className="mist-note">{uiText('请先绑定邮箱凭据')}</span>}
  </div>;
}
