import { LoadingRows } from '../../PageLoading';
import { uiText, ui } from '../../../../../services/interfaceLanguage';
/**
 * 平台 AI 调用链（平台设置 › 平台 AI 模型）：对所有公司生效，仅平台管理员可改。
 * ChatGPT 套餐与 API 服务按同一顺序调用，前一项失败自动换下一项；服务器环境配置始终在最后兜底。
 * API Key 只写不读：服务器只回传尾 4 位提示。ChatGPT 套餐沿用设备码连接面板。
 */
import React from 'react';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2, Zap } from 'lucide-react';
import { Banner, Button, CardHeader, Dialog, Drawer, Field, FormGrid, IconButton, Pill, Select, Switch, TextInput, useToast } from '../../../../../components/mist';
import { usePageNavigationGuard, type PageNavigationGuard } from '../../../../../components/mist/pageNavigation';
import { getAuthHeaders } from '../../../../../services/authHeaders';
import { AiSubscriptionPanel, type ChatgptSubscriptionStatus } from './AiSubscriptionPanel';
import { FailureNotice } from '../../runtime/FailureNotice';
import { requestMistAuthRecheck } from '../../runtime/authRecheck';
import { PlatformVoicePanel } from './PlatformVoicePanel';
import { useUnsavedGuard } from './useUnsavedGuard';

const draftSnapshot = (d: Draft) => JSON.stringify({ id: d.id ?? null, name: d.name, baseUrl: d.baseUrl, model: d.model, apiKey: d.apiKey });

type ApiProvider = { id: string; name: string; baseUrl: string; model: string; enabled: boolean; keyHint: string };
type ChainView = { chatgpt: ChatgptSubscriptionStatus | null; api: { providers: ApiProvider[]; order: string[] }; env: Array<{ id: string; host: string; model: string }>; supportsApi: boolean };
type Draft = { id?: string; keyHint?: string; name: string; baseUrl: string; model: string; apiKey: string };
type TestResult = 'running' | { ok: boolean; text: string };

const SLOT = 'chatgpt-subscription';
const BASE = '/api/mist/ai/platform-model';
const MAX = 10;
const PRESETS = [
  { value: '', label: '自定义' },
  { value: 'https://api.openai.com/v1', label: 'OpenAI' },
  { value: 'https://ark.cn-beijing.volces.com/api/v3', label: '火山方舟' },
  { value: 'https://api.deepseek.com/v1', label: 'DeepSeek' },
  { value: 'https://open.bigmodel.cn/api/paas/v4', label: '智谱 GLM' },
  { value: 'https://dashscope.aliyuncs.com/compatible-mode/v1', label: '通义千问' },
];
const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };
function sanitizeProviderError(raw: string, fallback = '请求未完成，请重试'): string {
  const text = raw.trim();
  if (!text) return fallback;
  if (/ETIMEDOUT|timeout|timed out|AbortError/i.test(text)) return '连接模型服务超时，请检查网络或服务地址';
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|EHOSTUNREACH|Failed to fetch|NetworkError|Load failed|fetch failed/i.test(text)) {
    return '无法连接到模型服务，请检查服务地址与网络设置';
  }
  if (/401|403|unauthorized|invalid[_ ]api[_ ]key|authentication|incorrect api key/i.test(text)) {
    return '模型服务认证失败，请检查密钥配置';
  }
  if (/429|rate[_ ]limit|too many requests|insufficient[_ ]quota/i.test(text)) {
    return '模型服务请求频率受限或额度不足，请稍后重试';
  }
  if (/Model API (?:stream )?failed|HTTP \d+/i.test(text)) {
    return fallback;
  }
  return text;
}
const message = (e: unknown, fallback = '请求未完成，请重试') => {
  if (e instanceof TypeError) return '无法连接到服务器，请检查网络后重试';
  if (e instanceof Error) {
    if (e.name === 'AbortError') return '请求超时，请检查网络后重试';
    return sanitizeProviderError(e.message, fallback);
  }
  return fallback;
};

const PROVIDER_REQUEST_TIMEOUT_MS = 30_000;
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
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
  const callerSignal = init.signal;
  const onAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort(callerSignal.reason);
    else callerSignal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), PROVIDER_REQUEST_TIMEOUT_MS);
  let res: Response;
  let body: any;
  try {
    res = await raceAbort(fetch(path, { ...init, signal: controller.signal, headers: { ...getAuthHeaders(), ...(init.body ? { 'Content-Type': 'application/json' } : {}) }, credentials: 'include' }), controller.signal);
    if (res.status === 401 && !callerSignal?.aborted) requestMistAuthRecheck();
    body = await raceAbort(res.json().catch(() => null), controller.signal);
  } catch (e) {
    throw new Error(message(e, '无法连接到服务器，请检查网络后重试'));
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onAbort);
  }
  if (!res.ok) throw new Error(sanitizeProviderError(String(body?.error?.message ?? body?.message ?? ''), '平台 AI 配置请求未完成'));
  if (!body) throw new Error('平台 AI 配置没有返回可核对的结果');
  return body;
}

export function PlatformAiProvidersPanel({ sessionKey }: { sessionKey: string }) {
  const [view, setView] = React.useState<ChainView | null>(null), [error, setError] = React.useState(''), [busy, setBusy] = React.useState(false);
  const [draft, setDraft] = React.useState<Draft | null>(null), [initialDraft, setInitialDraft] = React.useState<string | null>(null), [removing, setRemoving] = React.useState<ApiProvider | null>(null), [tests, setTests] = React.useState<Record<string, TestResult>>({});
  const live = React.useRef(sessionKey); live.current = sessionKey;
  const mountedRef = React.useRef(true);
  const readSeqRef = React.useRef(0);
  const readAbortRef = React.useRef<AbortController | null>(null);
  const testAbortsRef = React.useRef<Map<string, AbortController>>(new Map());
  const submitLockRef = React.useRef<symbol | null>(null);
  const abortReadsAndTests = React.useCallback(() => {
    readAbortRef.current?.abort();
    readAbortRef.current = null;
    for (const c of testAbortsRef.current.values()) c.abort();
    testAbortsRef.current.clear();
  }, []);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortReadsAndTests();
    };
  }, [abortReadsAndTests]);
  const toast = useToast();
  const draftDirty = !busy && !!draft && initialDraft !== null && draftSnapshot(draft) !== initialDraft;
  const unsaved = useUnsavedGuard({ dirty: draftDirty });
  const inFlightGuard = React.useMemo<PageNavigationGuard>(() => {
    const fn: PageNavigationGuard = (_proceed, onCancel) => { onCancel?.(); };
    fn.isActive = () => busy || submitLockRef.current !== null;
    return fn;
  }, [busy]);
  usePageNavigationGuard(inFlightGuard, busy);
  const openDraft = (next: Draft) => { setError(''); setDraft(next); setInitialDraft(draftSnapshot(next)); unsaved.restore(); };
  const requestCloseDraft = () => { if (!busy) unsaved.guard(() => { setDraft(null); setInitialDraft(null); setError(''); }); };
  // 旧版服务端只返回 ChatGPT 状态：仍显示套餐连接，API 服务入口提示待服务端更新。
  const apply = (body: any) => setView({ chatgpt: body?.chatgpt ?? null, api: body?.api ?? { providers: [], order: [SLOT] }, env: Array.isArray(body?.env) ? body.env : [], supportsApi: Boolean(body?.api) });
  const read = React.useCallback(async () => {
    readAbortRef.current?.abort();
    const controller = new AbortController();
    readAbortRef.current = controller;
    const bound = live.current;
    const seq = ++readSeqRef.current;
    try { const body = await call(BASE, { signal: controller.signal }); if (mountedRef.current && bound === live.current && seq === readSeqRef.current && !controller.signal.aborted) { apply(body); setError(''); } }
    catch (e) { if (mountedRef.current && bound === live.current && seq === readSeqRef.current && !controller.signal.aborted) setError(message(e)); }
    finally { if (readAbortRef.current === controller) readAbortRef.current = null; }
  }, []);
  React.useEffect(() => { abortReadsAndTests(); readSeqRef.current += 1; submitLockRef.current = null; setView(null); setDraft(null); setInitialDraft(null); setRemoving(null); setTests({}); setError(''); setBusy(false); }, [sessionKey, abortReadsAndTests]);
  React.useEffect(() => { void read(); }, [sessionKey, read]);

  const mutate = async (path: string, init: RequestInit) => {
    if (submitLockRef.current !== null) return false;
    const lockToken = Symbol('submit');
    submitLockRef.current = lockToken;
    const bound = live.current; readSeqRef.current += 1; setBusy(true); setError('');
    try {
      const body = await call(path, init);
      if (mountedRef.current && bound === live.current) { readSeqRef.current += 1; apply(body); }
      return mountedRef.current && bound === live.current;
    } catch (e) {
      if (mountedRef.current && bound === live.current) setError(message(e));
      return false;
    } finally {
      if (submitLockRef.current === lockToken) {
        submitLockRef.current = null;
        if (mountedRef.current && bound === live.current) setBusy(false);
      }
    }
  };
  const move = (id: string, delta: number) => {
    if (!view || busy || submitLockRef.current !== null) return;
    const order = [...view.api.order], i = order.indexOf(id), j = i + delta;
    if (i < 0 || j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    void mutate(BASE + '/order', { method: 'PUT', body: JSON.stringify({ order }) });
  };
  const save = async () => {
    if (!draft || busy || submitLockRef.current !== null) return;
    const fields = { name: draft.name, baseUrl: draft.baseUrl, model: draft.model };
    const editing = Boolean(draft.id);
    const done = await mutate(editing ? `${BASE}/providers/${draft.id}` : `${BASE}/providers`, { method: editing ? 'PATCH' : 'POST', body: JSON.stringify(editing ? { ...fields, ...(draft.apiKey ? { apiKey: draft.apiKey } : {}) } : { ...fields, apiKey: draft.apiKey }) });
    if (done) { unsaved.release(); setDraft(null); setInitialDraft(null); toast(editing ? 'API 服务已更新' : 'API 服务已添加'); }
  };
  const test = async (id: string) => {
    testAbortsRef.current.get(id)?.abort();
    const controller = new AbortController();
    testAbortsRef.current.set(id, controller);
    const bound = live.current;
    setTests(t => ({ ...t, [id]: 'running' }));
    try {
      const r = await call(`${BASE}/providers/${id}/test`, { method: 'POST', body: '{}', signal: controller.signal });
      if (mountedRef.current && bound === live.current && !controller.signal.aborted) setTests(t => ({ ...t, [id]: r.ok ? { ok: true, text: `${uiText('连接正常')} · ${r.latencyMs} ms` } : { ok: false, text: sanitizeProviderError(String(r.error || ''), '模型服务连接失败，请检查接口地址与密钥配置') } }));
    } catch (e) { if (mountedRef.current && bound === live.current && !controller.signal.aborted) setTests(t => ({ ...t, [id]: { ok: false, text: message(e, '模型服务连接失败，请检查网络后重试') } })); }
    finally { if (testAbortsRef.current.get(id) === controller) testAbortsRef.current.delete(id); }
  };
  const remove = async () => {
    if (!removing || busy || submitLockRef.current !== null) return;
    if (await mutate(`${BASE}/providers/${removing.id}`, { method: 'DELETE' })) { setRemoving(null); toast('API 服务已删除'); }
  };

  if (!view) return <div className="mist-card-body">{error
    ? <Banner tone="warn" title={uiText("平台 AI 配置暂不可读")} preserveText actions={<Button size="sm" onClick={() => void read()}>{uiText("重新读取")}</Button>}>{uiText(error)}</Banner>
    : <LoadingRows label="正在读取平台 AI 配置…" />}</div>;

  const providers = new Map(view.api.providers.map(p => [p.id, p]));
  const order = view.api.order;
  const valid = !!draft && !!draft.name.trim() && !!draft.baseUrl.trim() && !!draft.model.trim() && (!!draft.id || !!draft.apiKey.trim());
  const preset = draft ? PRESETS.find(p => p.value && p.value === draft.baseUrl)?.value ?? '' : '';
  return <>
    <CardHeader title={uiText("平台 AI 模型")} />
    <div className="mist-card-body">
      {error && !draft && !removing && <FailureNotice title={"平台 AI 配置未保存"} detail={error} />}
      <ol className="mist-ai-chain" aria-label={uiText("平台 AI 调用顺序")}>
        {order.map((id, i) => {
          const arrows = <><IconButton size="sm" icon={ArrowUp} label={uiText("上移")} data-ai-sensitive="true" disabled={busy || i === 0} onClick={() => move(id, -1)} /><IconButton size="sm" icon={ArrowDown} label={uiText("下移")} data-ai-sensitive="true" disabled={busy || i === order.length - 1} onClick={() => move(id, 1)} /></>;
          if (id === SLOT) {
            const c = view.chatgpt;
            return <li key={id} className="mist-ai-chain-row">
              <span className="mist-ai-chain-n">{uiText(i + 1)}</span>
              <div className="mist-ai-chain-t"><b>{uiText("ChatGPT 套餐")}</b><span>{c?.connected ? [c.email, c.model].filter(Boolean).join(' · ') : uiText(c?.enabled === false ? '服务器未启用订阅连接，调用时跳过' : '尚未连接，调用时跳过；可在下方连接')}</span></div>
              <Pill tone={c?.connected ? 'ok' : 'neutral'}>{uiText(c?.connected ? '已连接' : '未连接')}</Pill>
              <div className="mist-ai-chain-acts">{arrows}</div>
            </li>;
          }
          const p = providers.get(id);
          if (!p) return null;
          const t = tests[id];
          return <li key={id} className="mist-ai-chain-row" data-off={!p.enabled || undefined}>
            <span className="mist-ai-chain-n">{uiText(i + 1)}</span>
            <div className="mist-ai-chain-t"><b>{p.name}</b><span>{hostOf(p.baseUrl)} · {p.model} · Key {p.keyHint}</span>{t && t !== 'running' && <span className="mist-ai-chain-test" data-ok={t.ok || undefined} role="status">{t.text}</span>}</div>
            <Switch name={`provider-enabled-${p.id}`} ariaLabel={p.enabled ? ui`停用 ${p.name}` : ui`启用 ${p.name}`} preserveAriaLabel data-ai-sensitive="true" checked={p.enabled} disabled={busy} onChange={enabled => void mutate(`${BASE}/providers/${p.id}`, { method: 'PATCH', body: JSON.stringify({ enabled }) })} />
            <div className="mist-ai-chain-acts">
              <Button size="sm" variant="quiet" icon={Zap} loading={t === 'running'} disabled={busy || t === 'running'} data-ai-sensitive="true" onClick={() => void test(p.id)}>{uiText("测试")}</Button>
              <IconButton size="sm" icon={Pencil} label={ui`编辑 ${p.name}`} preserveLabel disabled={busy} onClick={() => openDraft({ id: p.id, keyHint: p.keyHint, name: p.name, baseUrl: p.baseUrl, model: p.model, apiKey: '' })} />
              <IconButton size="sm" icon={Trash2} label={ui`删除 ${p.name}`} preserveLabel disabled={busy} onClick={() => { setError(''); setRemoving(p); }} />
              {arrows}
            </div>
          </li>;
        })}
        {view.env.map(e => <li key={e.id} className="mist-ai-chain-row" data-env>
          <span className="mist-ai-chain-n">{uiText("兜底")}</span>
          <div className="mist-ai-chain-t"><b>{uiText("服务器环境配置")}</b><span>{e.host} · {e.model}{uiText(" · 由服务器部署配置，此处只读")}</span></div>
        </li>)}
      </ol>
      {view.supportsApi ? <div className="mist-row" style={{ flexWrap: 'wrap' }}>
        <Button variant="ai" icon={Plus} disabled={busy || view.api.providers.length >= MAX} onClick={() => openDraft({ name: '', baseUrl: '', model: '', apiKey: '' })}>{uiText("添加 API 服务")}</Button>
        <span className="mist-note">{uiText("支持 OpenAI 兼容接口：OpenAI、火山方舟、DeepSeek、智谱、通义千问或自建服务。")}</span>
      </div> : <Banner variant="status" tone="neutral" title={uiText("API 服务未启用")} />}
    </div>
    <AiSubscriptionPanel mode="platform" bare sessionKey={sessionKey} onChange={() => void read()} />
    <Drawer open={!!draft} onClose={requestCloseDraft} title={uiText(draft?.id ? '编辑 API 服务' : '添加 API 服务')} sub={uiText("Key 只保存在服务器，保存后不再显示。")}
      footer={<><Button disabled={busy} onClick={requestCloseDraft}>{uiText("取消")}</Button><Button variant="primary" loading={busy} disabled={!valid || busy} onClick={() => void save()}>{uiText("保存")}</Button></>}>
      {draft && <>
        {error && <Banner tone="bad" title={uiText("未能保存")} preserveText>{uiText(error)}</Banner>}
        <FormGrid cols={1}>
          {!draft.id && <Field label={uiText("服务商")}><Select aria-label={uiText("服务商")} value={preset} options={PRESETS} disabled={busy} onChange={e => { const value = e.target.value, label = PRESETS.find(p => p.value === value)?.label ?? ''; setDraft(d => d && ({ ...d, baseUrl: value || d.baseUrl, name: d.name || (value ? label : '') })); }} /></Field>}
          <Field label={uiText("名称")}><TextInput aria-label={uiText("名称")} value={draft.name} maxLength={60} disabled={busy} onChange={e => setDraft(d => d && ({ ...d, name: e.target.value }))} /></Field>
          <Field label={uiText("接口地址")} hint={uiText("OpenAI 兼容接口的 Base URL，例如 https://api.openai.com/v1")}><TextInput aria-label={uiText("接口地址")} value={draft.baseUrl} maxLength={300} disabled={busy} onChange={e => setDraft(d => d && ({ ...d, baseUrl: e.target.value }))} /></Field>
          <Field label={uiText("模型标识")} hint={uiText("填写服务商的模型 ID，例如 deepseek-chat、doubao-1.5-pro-32k")}><TextInput aria-label={uiText("模型标识")} value={draft.model} maxLength={120} disabled={busy} onChange={e => setDraft(d => d && ({ ...d, model: e.target.value }))} /></Field>
          <Field label="API Key" hint={draft.id ? ui`留空则保留当前 Key（${draft.keyHint}）` : uiText('仅保存在服务器私有目录，任何页面都不会再显示')}><TextInput aria-label="API Key" type="password" autoComplete="off" value={draft.apiKey} maxLength={512} disabled={busy} onChange={e => setDraft(d => d && ({ ...d, apiKey: e.target.value }))} /></Field>
        </FormGrid>
      </>}
    </Drawer>
    <PlatformVoicePanel sessionKey={sessionKey} />
    <Dialog open={!!removing} tone="bad" onClose={() => { if (!busy) setRemoving(null); }} title={removing ? ui`删除「${removing.name}」？` : ''} preserveTitle description={uiText("删除后平台 AI 不再调用此服务，服务器上保存的 Key 一并删除。")}
      footer={<><Button disabled={busy} onClick={() => setRemoving(null)}>{uiText("取消")}</Button><Button variant="danger" loading={busy} disabled={busy} onClick={() => void remove()}>{uiText("删除")}</Button></>}>
      {error && removing && <Banner tone="bad" title={uiText("未能删除")} preserveText>{uiText(error)}</Banner>}
    </Dialog>
    {unsaved.dialog}
  </>;
}
