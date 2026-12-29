import { LoadingRows } from '../../PageLoading';
import { interfaceLocale } from '../../../../../services/interfaceLanguage';
import { uiText, ui } from '../../../../../services/interfaceLanguage';
/**
 * ChatGPT 订阅连接卡片：设备码登录在用户自己的浏览器完成，令牌只保存在服务器。
 * platform：管理员为平台 AI（报价审阅、汇总、对账、业务问答）连接共用模型；
 * personal：个人连接，留给后续本机工作助手使用。
 */
import React from 'react';
import { ExternalLink, Link2, RefreshCw, Unlink } from 'lucide-react';
import { Banner, Button, Card, CardHeader, KeyValue, Pill, useToast } from '../../../../../components/mist';
import { getAuthHeaders } from '../../../../../services/authHeaders';
import { FailureNotice } from '../../runtime/FailureNotice';
import { requestMistAuthRecheck } from '../../runtime/authRecheck';

export type ChatgptSubscriptionStatus = { provider: 'chatgpt'; enabled: boolean; connected: boolean; email: string | null; plan: string | null; model: string; reasoning?: string; connectedAt: string | null };
type LoginView = { loginId: string; state: 'pending' | 'connected' | 'failed' | 'expired' | 'cancelled'; userCode: string; verificationUrl: string; expiresAt: string; message: string | null };

const SUBSCRIPTION_REQUEST_TIMEOUT_MS = 30_000;
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : Object.assign(new Error('Aborted'), { name: 'AbortError' }));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason instanceof Error ? signal.reason : Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      v => { signal.removeEventListener('abort', onAbort); resolve(v); },
      e => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}
async function call(path: string, init: RequestInit = {}) {
  const controller = new AbortController();
  let timedOut = false;
  const callerSignal = init.signal;
  const onAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort(callerSignal.reason);
    else callerSignal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, SUBSCRIPTION_REQUEST_TIMEOUT_MS);
  let res: Response;
  let body: any;
  try {
    res = await fetch(path, { ...init, signal: controller.signal, headers: { ...getAuthHeaders(), ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers as Record<string, string> ?? {}) }, credentials: 'include' });
    if (res.status === 401 && !callerSignal?.aborted) requestMistAuthRecheck();
    body = await raceAbort(res.json().catch(() => null), controller.signal);
  } catch (e) {
    if (timedOut) throw new Error('订阅连接请求超时，请检查网络后重试');
    throw e;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onAbort);
  }
  if (!res.ok) throw new Error(body?.error?.message ?? body?.message ?? '订阅连接请求未完成');
  if (!body) throw new Error('订阅连接没有返回可核对的结果');
  return body;
}
const time = (iso: string | null) => iso ? new Date(iso).toLocaleString(interfaceLocale(), {timeZone:'Asia/Shanghai',  hour12: false }) : '—';
const PLANS: Record<string, string> = { free: 'Free', go: 'Go', plus: 'Plus', pro: 'Pro', prolite: 'Pro Lite', promax: 'Pro Max', team: 'Team', business: 'Business', enterprise: 'Enterprise', edu: 'Edu' };
const planLabel = (plan: string | null) => plan ? PLANS[plan] ?? plan : uiText('已登录');
const REASONING: Record<string, string> = { low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高（max）' };
const reasoningLabel = (r: string) => REASONING[r] ? uiText(REASONING[r]) : r;
const ALLOWED_VERIFICATION_HOSTS = new Set(['auth.openai.com', 'chatgpt.com']);
const parseSafeVerificationUrl = (raw: string): string | null => {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    if (!ALLOWED_VERIFICATION_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    return parsed.toString();
  } catch {
    return null;
  }
};

type Profile = { id: string; label: string; reasoning: string };
const BASES = { platform: '/api/mist/ai/platform-model', personal: '/api/mist/ai/subscriptions' } as const;

export function AiSubscriptionPanel({ sessionKey, mode, onChange, bare }: { sessionKey: string; mode: keyof typeof BASES; onChange?: () => void; bare?: boolean }) {
  const BASE = BASES[mode];
  const [profiles, setProfiles] = React.useState<Profile[]>([]);
  const [status, setStatus] = React.useState<ChatgptSubscriptionStatus | null>(null);
  const [login, setLogin] = React.useState<LoginView | null>(null);
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
  const toast = useToast();
  const live = React.useRef(sessionKey); live.current = sessionKey;
  const changed = React.useRef(onChange); changed.current = onChange;
  const mountedRef = React.useRef(true);
  const readSeqRef = React.useRef(0);
  const readAbortRef = React.useRef<AbortController | null>(null);
  const submitLockRef = React.useRef<symbol | null>(null);
  const inFlightRef = React.useRef<symbol | null>(null);
  const connectedLoginIdRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; readAbortRef.current?.abort(); readAbortRef.current = null; };
  }, []);
  const read = React.useCallback(async () => {
    readAbortRef.current?.abort();
    const controller = new AbortController();
    readAbortRef.current = controller;
    const bound = live.current;
    const seq = ++readSeqRef.current;
    try { const body = await call(BASE, { signal: controller.signal }); if (mountedRef.current && bound === live.current && seq === readSeqRef.current && !controller.signal.aborted) { setStatus(body.chatgpt ?? null); setProfiles(Array.isArray(body.profiles) ? body.profiles : []); setError(''); } }
    catch (e) { if (mountedRef.current && bound === live.current && seq === readSeqRef.current && !controller.signal.aborted) { setError(e instanceof Error ? e.message : '无法读取订阅连接'); } }
    finally { if (readAbortRef.current === controller) readAbortRef.current = null; }
  }, [BASE]);
  React.useEffect(() => { readAbortRef.current?.abort(); readAbortRef.current = null; readSeqRef.current += 1; submitLockRef.current = null; connectedLoginIdRef.current = null; setStatus(null); setLogin(null); setError(''); setBusy(false); void read(); }, [sessionKey, read]);
  React.useEffect(() => {
    if (login?.state !== 'pending') return;
    const loginId = login.loginId;
    const bound = live.current;
    let cancelled = false;
    let stopped = false;
    let currentToken: symbol | null = null;
    let pollController: AbortController | null = null;
    const timer = setInterval(() => {
      if (cancelled || stopped || inFlightRef.current !== null) return;
      const token = Symbol('poll');
      currentToken = token;
      inFlightRef.current = token;
      const controller = new AbortController();
      pollController = controller;
      void (async () => {
        try {
          const body = await call(`${BASE}/chatgpt/login/${encodeURIComponent(loginId)}`, { signal: controller.signal });
          if (cancelled || controller.signal.aborted || !mountedRef.current || bound !== live.current) return;
          readSeqRef.current += 1;
          setLogin(body.login); setStatus(body.chatgpt ?? null); if (Array.isArray(body.profiles)) setProfiles(body.profiles);
          if (body.login?.state !== 'pending') {
            stopped = true;
            clearInterval(timer);
          }
          if (body.login?.state === 'connected' && connectedLoginIdRef.current !== loginId) {
            connectedLoginIdRef.current = loginId;
            toast(mode === 'platform' ? '平台模型已连接' : 'ChatGPT 订阅已连接');
            changed.current?.();
          }
        } catch (e) {
          if (cancelled || controller.signal.aborted || !mountedRef.current || bound !== live.current) return;
          stopped = true;
          clearInterval(timer);
          setLogin(null); setError(e instanceof Error ? e.message : '登录状态读取失败');
        } finally {
          if (pollController === controller) pollController = null;
          if (inFlightRef.current === token) inFlightRef.current = null;
          if (currentToken === token) currentToken = null;
        }
      })();
    }, 3000);
    return () => {
      cancelled = true;
      stopped = true;
      clearInterval(timer);
      pollController?.abort();
      pollController = null;
      if (currentToken && inFlightRef.current === currentToken) inFlightRef.current = null;
    };
  }, [login?.loginId, login?.state, mode, toast, BASE]);
  if (!status?.enabled) {
    const title = mode === 'platform' ? '平台订阅连接暂不可用' : '个人订阅连接暂不可用';
    if (error) return <Banner tone="warn" title={uiText(title)}>{uiText(error)}</Banner>;
    // 读取中与服务器未启用都要有交代，不能留一整页空白。
    const body = <div className="mist-card-body">{status
      ? <Banner variant="status" title={uiText("未启用 ChatGPT 订阅连接")} />
      : <LoadingRows label="正在读取订阅连接…" />}</div>;
    return bare ? body : <Card>{body}</Card>;
  }
  const start = async () => {
    if (busy || submitLockRef.current !== null) return;
    const lockToken = Symbol('submit');
    submitLockRef.current = lockToken;
    const bound = live.current; readSeqRef.current += 1; setBusy(true); setError('');
    try { const body = await call(`${BASE}/chatgpt/login`, { method: 'POST', body: '{}' }); if (mountedRef.current && bound === live.current) { connectedLoginIdRef.current = null; setLogin(body.login); } }
    catch (e) { if (mountedRef.current && bound === live.current) setError(e instanceof Error ? e.message : '发起连接失败'); }
    finally { if (submitLockRef.current === lockToken) { submitLockRef.current = null; if (mountedRef.current && bound === live.current) setBusy(false); } }
  };
  const disconnect = async () => {
    if (busy || submitLockRef.current !== null) return;
    const lockToken = Symbol('submit');
    submitLockRef.current = lockToken;
    const bound = live.current; readSeqRef.current += 1; setBusy(true); setError('');
    try { const body = await call(`${BASE}/chatgpt/disconnect`, { method: 'POST', body: '{}' }); if (mountedRef.current && bound === live.current) { readSeqRef.current += 1; connectedLoginIdRef.current = null; setStatus(body.chatgpt ?? null); setLogin(null); toast(mode === 'platform' ? '已断开平台模型' : '已断开 ChatGPT 订阅'); changed.current?.(); } }
    catch (e) { if (mountedRef.current && bound === live.current) setError(e instanceof Error ? e.message : '断开失败'); }
    finally { if (submitLockRef.current === lockToken) { submitLockRef.current = null; if (mountedRef.current && bound === live.current) setBusy(false); } }
  };
  const copy = async () => { if (!login) return; try { await navigator.clipboard.writeText(login.userCode); toast('验证码已复制'); } catch { toast('请手动输入验证码'); } };
  const pending = login?.state === 'pending';
  const safeVerificationUrl = login ? parseSafeVerificationUrl(login.verificationUrl) : null;
  const Wrap = bare ? React.Fragment : Card;
  return <Wrap>
    <CardHeader title={uiText(mode === 'platform' ? 'ChatGPT 套餐连接' : '我的 ChatGPT 订阅')} sub={uiText(mode === 'platform' ? '登录在 OpenAI 完成，凭据仅存服务器' : '个人账号调用，登录凭据仅存服务器')} tools={status.connected ? <Pill tone="ok">{uiText("已连接")}</Pill> : <Pill>{uiText("未连接")}</Pill>} />
    {error && <FailureNotice title={"订阅连接未完成"} detail={error} />}
    {status.connected ? <>
      <KeyValue items={[{ label: '账号', value: status.email ?? '—' }, { label: '套餐', value: planLabel(status.plan) }, { label: '模型', value: status.model, mono: true }, ...(mode === 'personal' ? [{ label: '推理强度', value: status.reasoning ? reasoningLabel(status.reasoning) : '—' }] : []), { label: '连接时间', value: time(status.connectedAt) }, ...profiles.map(p => ({ label: p.label, value: `${uiText('推理')} ${reasoningLabel(p.reasoning)}` }))]} />
      <div className="mist-card-body"><div className="mist-row"><Button icon={Unlink} disabled={busy} loading={busy} data-ai-sensitive="true" onClick={() => void disconnect()}>{uiText("断开连接")}</Button></div></div>
    </> : pending && login ? <>
      <div className="mist-card-body"><Banner tone="ai" title={uiText("在 OpenAI 页面输入验证码")}>{uiText("打开验证页并登录你的 ChatGPT 账号，输入下方验证码后此处会自动更新。若提示未开启设备码登录，请在 ChatGPT 设置的安全选项中允许 Codex 设备码授权。")}</Banner></div>
      <KeyValue items={[{ label: '验证码', value: login.userCode, mono: true }, { label: '验证页', value: login.verificationUrl, mono: true }, { label: '有效期至', value: time(login.expiresAt) }]} />
      <div className="mist-card-body"><div className="mist-row">
        <Button variant="primary" icon={ExternalLink} disabled={!safeVerificationUrl} onClick={() => { if (safeVerificationUrl) window.open(safeVerificationUrl, '_blank', 'noopener,noreferrer'); }}>{uiText("打开验证页")}</Button>
        <Button onClick={() => void copy()}>{uiText("复制验证码")}</Button>
        <span className="mist-note">{uiText("等待授权…")}</span>
      </div></div>
    </> : <div className="mist-card-body">
      {login && login.state !== 'connected' && <Banner tone="warn" title={uiText(login.state === 'expired' ? '验证码已过期' : '授权未完成')}>{login.message ? uiText(login.message) : uiText('请重新发起连接')}</Banner>}
      <p className="mist-note">{uiText(mode === 'platform' ? '测试期所有公司的平台 AI 都会使用此账号的订阅额度，业务资料会发送给 OpenAI。生产期由企业 API 统一调用。' : '工作助手只使用你本人的订阅额度；请勿共享个人账号。')}</p>
      <div className="mist-row">
        <Button variant="ai" icon={login ? RefreshCw : Link2} disabled={busy} loading={busy} data-ai-sensitive="true" onClick={() => void start()}>{uiText(login ? '重新连接' : mode === 'platform' ? '连接 ChatGPT 账号作为平台模型' : '连接我的 ChatGPT 账号')}</Button>
      </div>
    </div>}
  </Wrap>;
}
