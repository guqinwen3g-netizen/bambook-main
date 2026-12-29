import { LoadingRows } from '../../PageLoading';
import React from 'react';
import { Banner, Button, CardHeader, Dialog, Field, FormGrid, Pill, Switch, TextInput, useToast } from '../../../../../components/mist';
import { getAuthHeaders } from '../../../../../services/authHeaders';
import { uiText } from '../../../../../services/interfaceLanguage';
import { FailureNotice } from '../../runtime/FailureNotice';
import { requestMistAuthRecheck } from '../../runtime/authRecheck';
import { useUnsavedGuard } from './useUnsavedGuard';
import type { PlatformVoiceView } from '../../../../../server/src/ai/platformVoice';

const BASE = '/api/mist/ai/platform-model/voice';
const voiceSnapshot = (v: PlatformVoiceView, key: string) => JSON.stringify({ enabled: v.enabled, voice: v.voice, speed: v.speed, loudness: v.loudness, key });
const VOICE_CONFIG_TIMEOUT_MS = 30_000;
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
async function request(init?: RequestInit): Promise<PlatformVoiceView> {
  const controller = new AbortController();
  let timedOut = false;
  const callerSignal = init?.signal;
  const onAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort(callerSignal.reason);
    else callerSignal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, VOICE_CONFIG_TIMEOUT_MS);
  let response: Response;
  let body: any;
  try {
    response = await fetch(BASE, { ...init, signal: controller.signal, credentials: 'include', headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' } });
    if (response.status === 401 && !callerSignal?.aborted) requestMistAuthRecheck();
    body = await raceAbort(response.json().catch(() => null), controller.signal);
  } catch (e) {
    if (timedOut) throw new Error('语音配置请求超时，请检查网络后重试');
    throw e;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onAbort);
  }
  if (!response.ok || !body) throw new Error(body?.error?.message || '语音配置未完成，请重试');
  return body;
}
export function PlatformVoicePanel({ sessionKey }: { sessionKey: string }) {
  const [view, setView] = React.useState<PlatformVoiceView | null>(null), [initial, setInitial] = React.useState<string | null>(null), [key, setKey] = React.useState('');
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState(''), [removing, setRemoving] = React.useState(false);
  const savedViewRef = React.useRef<PlatformVoiceView | null>(null);
  const live = React.useRef(sessionKey); live.current = sessionKey;
  const mountedRef = React.useRef(true);
  const readSeqRef = React.useRef(0);
  const readAbortRef = React.useRef<AbortController | null>(null);
  const submitLockRef = React.useRef<symbol | null>(null);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; readAbortRef.current?.abort(); readAbortRef.current = null; };
  }, []);
  const toast = useToast();
  const dirty = !!view && initial !== null && voiceSnapshot(view, key) !== initial;
  const unsaved = useUnsavedGuard({ dirty });
  const unsavedRestoreRef = React.useRef(unsaved.restore);
  unsavedRestoreRef.current = unsaved.restore;
  const read = React.useCallback(async () => {
    readAbortRef.current?.abort();
    const controller = new AbortController();
    readAbortRef.current = controller;
    const bound = live.current; const seq = ++readSeqRef.current; setError('');
    try {
      const next = await request({ signal: controller.signal });
      if (mountedRef.current && bound === live.current && seq === readSeqRef.current && !controller.signal.aborted) { savedViewRef.current = next; setView(next); setInitial(voiceSnapshot(next, '')); setKey(''); }
    } catch (e) {
      if (mountedRef.current && bound === live.current && seq === readSeqRef.current && !controller.signal.aborted) { unsavedRestoreRef.current(); setError(e instanceof Error ? e.message : '语音配置读取失败'); }
    } finally {
      if (readAbortRef.current === controller) readAbortRef.current = null;
    }
  }, []);
  React.useEffect(() => { readAbortRef.current?.abort(); readAbortRef.current = null; readSeqRef.current += 1; submitLockRef.current = null; savedViewRef.current = null; unsavedRestoreRef.current(); setView(null); setInitial(null); setKey(''); setError(''); setBusy(false); setRemoving(false); void read(); }, [sessionKey, read]);
  const save = async (remove = false) => {
    if (!view || busy || submitLockRef.current !== null) return;
    const lockToken = Symbol('submit');
    submitLockRef.current = lockToken;
    const bound = live.current; readSeqRef.current += 1; setBusy(true); setError('');
    unsaved.release();
    const trimmedKey = key.trim();
    const baseline = remove ? (savedViewRef.current ?? view) : view;
    try {
      const next = await request({ method: 'PUT', body: JSON.stringify({ revision: view.revision, enabled: remove ? false : view.enabled, voice: baseline.voice, speed: baseline.speed, loudness: baseline.loudness, ...(remove ? { clearKey: true } : trimmedKey ? { apiKey: trimmedKey } : {}) }) });
      if (mountedRef.current && bound === live.current) { readSeqRef.current += 1; savedViewRef.current = next; unsavedRestoreRef.current(); setView(next); setInitial(voiceSnapshot(next, '')); setKey(''); setRemoving(false); toast(uiText(remove ? '已移除语音连接' : '语音配置已保存')); }
    } catch (e) {
      if (mountedRef.current && bound === live.current) { unsavedRestoreRef.current(); setError(e instanceof Error ? e.message : '语音配置未保存'); }
    } finally {
      if (submitLockRef.current === lockToken) {
        submitLockRef.current = null;
        if (mountedRef.current && bound === live.current) setBusy(false);
      }
    }
  };
  const valid = view && /^[a-zA-Z0-9_-]{1,100}$/.test(view.voice) && [view.speed, view.loudness].every(value => Number.isInteger(value) && value >= -50 && value <= 100) && (!view.enabled || view.hasKey || key.trim());
  return <section aria-label={uiText('实时语音')}>
    <CardHeader title={uiText('实时语音')} tools={view ? <Pill tone={view.configured ? 'ok' : 'neutral'}>{uiText(view.configured ? '已配置' : '未配置')}</Pill> : undefined} />
    <div className="mist-card-body">
      {error && !removing && <FailureNotice title="语音配置未完成" detail={error} retry={() => unsaved.guard(() => void read())} />}
      {!view && !error && <LoadingRows label="正在读取语音配置…" />}
      {view && <>
        <div className="mist-row"><Switch ariaLabel={uiText('启用实时语音')} checked={view.enabled} disabled={busy} onChange={enabled => setView({ ...view, enabled })} /><span>{uiText('豆包实时语音')}</span></div>
        <FormGrid cols={2}>
          <Field label="API Key" hint={view.hasKey ? uiText('留空保留当前连接') : undefined}><TextInput aria-label={uiText('实时语音 API Key')} type="password" autoComplete="off" value={key} maxLength={1024} disabled={busy} onChange={e => setKey(e.target.value)} /></Field>
          <Field label={uiText('音色 ID')} required><TextInput aria-label={uiText('音色 ID')} value={view.voice} maxLength={100} disabled={busy} onChange={e => setView({ ...view, voice: e.target.value })} /></Field>
          <Field label={uiText('语速')}><TextInput aria-label={uiText('语速')} type="number" min={-50} max={100} value={Number.isNaN(view.speed) ? '' : String(view.speed)} disabled={busy} onChange={e => setView({ ...view, speed: e.target.value === '' ? NaN : Number(e.target.value) })} /></Field>
          <Field label={uiText('音量')}><TextInput aria-label={uiText('音量')} type="number" min={-50} max={100} value={Number.isNaN(view.loudness) ? '' : String(view.loudness)} disabled={busy} onChange={e => setView({ ...view, loudness: e.target.value === '' ? NaN : Number(e.target.value) })} /></Field>
        </FormGrid>
        <div className="mist-row" data-wrap=""><Button disabled={busy} onClick={() => unsaved.guard(() => void read())}>{uiText('刷新')}</Button>{view.hasKey && <Button disabled={busy} onClick={() => { setError(''); setRemoving(true); }}>{uiText('移除连接')}</Button>}<span className="mist-spacer" /><Button disabled={busy || !valid} loading={busy} onClick={() => void save()}>{uiText('保存')}</Button></div>
      </>}
    </div>
    <Dialog open={removing} title={uiText('移除语音连接？')} tone="bad" onClose={() => { if (!busy) { setError(''); setRemoving(false); } }} footer={<><Button disabled={busy} onClick={() => { setError(''); setRemoving(false); }}>{uiText('取消')}</Button><Button variant="danger" loading={busy} disabled={busy} onClick={() => void save(true)}>{uiText('移除')}</Button></>}>
      {error && <Banner tone="bad" title={uiText('语音配置未完成')} preserveText>{uiText(error)}</Banner>}
    </Dialog>
    {unsaved.dialog}
  </section>;
}
