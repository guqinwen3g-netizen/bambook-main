import { uiText, ui, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
/** 设置 · 安全：修改当前账号登录密码（服务器 /auth/change-password 校验当前密码）；管理员重置密码后的强制改密页。 */
import React from 'react';
import { KeyRound, LogOut, Mail, MonitorSmartphone } from 'lucide-react';
import { BAMBOOK_BRAND } from '../../../../server/src/shared/brand';
import { MistMark, MistWordmark } from '../../../../components/mist/MistMark';
import { Field, FormGrid, TextInput } from '../../../../components/mist/form';
import { Dialog, useToast } from '../../../../components/mist/overlays';
import { SettingRow } from '../../../../components/mist/patterns';
import { Banner, Button } from '../../../../components/mist/primitives';
import { changeEmail, changePassword, logoutAllSessions, mapAuthErrorMessage, sendVerificationCode } from '../../../../services/authService';
import { useMistSession } from '../runtime/auth';
import { passwordOk } from '../runtime/passwordRule';
import { useUnsavedGuard } from './modules/useUnsavedGuard';

const MIN = 8;
function explain(error: unknown, fallback = '密码未修改，请重试') {
  const mapped = typeof mapAuthErrorMessage === 'function' ? mapAuthErrorMessage(error, fallback) : '';
  const text = mapped || (error instanceof Error ? error.message : '');
  if (/incorrect|INVALID_CREDENTIALS/i.test(text)) return '当前密码不正确';
  if (/Not logged in|expired|UNAUTHORIZED|登录凭证已过期/i.test(text)) return '登录已失效，请重新登录后再修改';
  if (/at least|WEAK_PASSWORD|至少 8 个字符/i.test(text)) return `新密码须包含字母和数字，至少 ${MIN} 位`;
  if (/Failed to fetch|NetworkError|Load failed|AbortError/i.test(text)) return '服务器不可达或超时，请检查网络';
  if (/服务暂时异常|服务异常/.test(text)) return text;
  const isRawProtocolError = /^(?:HTTP\s+\d{3}\b|request failed\b|fetch failed\b)/i.test(text.trim());
  return text && !isRawProtocolError ? text : fallback;
}

function usePasswordForm(onDone: () => void | Promise<void>, currentLabel = '当前密码', sessionKey?: string) {
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
  const [current, setCurrent] = React.useState(''), [next, setNext] = React.useState(''), [confirm, setConfirm] = React.useState('');
  const busyRef = React.useRef(false), mountedRef = React.useRef(true);
  const epochRef = React.useRef(0), liveSessionRef = React.useRef(sessionKey);
  liveSessionRef.current = sessionKey;
  React.useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const reset = () => { setCurrent(''); setNext(''); setConfirm(''); setError(''); };
  React.useEffect(() => {
    epochRef.current += 1;
    busyRef.current = false;
    setBusy(false);
    reset();
  }, [sessionKey]);
  const submit = async () => {
    if (busyRef.current || busy) return;
    if (!current) return setError(ui`请填写${uiText(currentLabel)}`);
    if (!passwordOk(next)) return setError(ui`新密码须包含字母和数字，至少 ${MIN} 位`);
    if (next === current) return setError(ui`新密码不能与${uiText(currentLabel)}相同`);
    if (next !== confirm) return setError(uiText('两次输入的新密码不一致'));
    const boundEpoch = epochRef.current, boundSession = liveSessionRef.current;
    const isCurrent = () => mountedRef.current && epochRef.current === boundEpoch && liveSessionRef.current === boundSession;
    busyRef.current = true; setBusy(true); setError('');
    try {
      let changed = false;
      try {
        await changePassword(current, next);
        changed = true;
        if (!isCurrent()) return;
        reset();
      } catch (e) {
        if (isCurrent()) setError(explain(e));
      }
      if (changed && isCurrent()) {
        try {
          await onDone();
        } catch (e) {
          if (isCurrent()) setError(explain(e, '密码已修改，同步会话失败，请刷新页面后重试'));
        }
      }
    } finally {
      if (epochRef.current === boundEpoch) {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    }
  };
  const formId = React.useId();
  const fields = <form id={formId} onSubmit={e => { e.preventDefault(); void submit(); }}><FormGrid>
    <Field label={uiText(currentLabel)} required full><TextInput type="password" autoComplete="current-password" value={current} disabled={busy} onChange={e => setCurrent(e.target.value)} /></Field>
    <Field label={uiText("新密码")} required hint={ui`至少 ${MIN} 位`}><TextInput type="password" autoComplete="new-password" value={next} disabled={busy} onChange={e => setNext(e.target.value)} /></Field>
    <Field label={uiText("确认新密码")} required><TextInput type="password" autoComplete="new-password" value={confirm} disabled={busy} onChange={e => setConfirm(e.target.value)} /></Field>
  </FormGrid></form>;
  const dirty = Boolean(current || next || confirm);
  return { busy, error, reset, submit, fields, formId, dirty };
}

/** 首次登录（初始密码）或管理员重置密码后：改密前不进入工作台。 */
export function ForcedPasswordChangePage() {
  useInterfaceLanguage();
  const session = useMistSession(), toast = useToast();
  const firstLogin = session.user?.passwordChangeReason === 'initial';
  const [logoutErr, setLogoutErr] = React.useState('');
  const [syncNotice, setSyncNotice] = React.useState('');
  const mountedRef = React.useRef(true);
  React.useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const form = usePasswordForm(async () => {
    setSyncNotice('');
    toast('登录密码已修改');
    try {
      await session.refresh();
    } catch {
      if (mountedRef.current) setSyncNotice('登录密码已修改，但刷新登录状态未完成，请重试刷新。');
    }
  }, firstLogin ? '初始密码' : '临时密码', session.sessionKey);
  const doLogout = async () => {
    if (form.busy || session.signingOut) return;
    setLogoutErr('');
    try {
      await session.logout();
    } catch (e) {
      if (mountedRef.current) setLogoutErr(explain(e, '退出登录失败，请重试'));
    }
  };
  const logoutUnconfirmed = session.logoutUnconfirmed === true || logoutErr.startsWith('服务器退出未确认');
  return <div className="mist-auth">
    <div className="mist-auth-brand">
      <MistMark className="mist-hero-ring" />
      <div className="mist-brand" style={{ padding: 0 }}><MistMark /><MistWordmark /></div>
      <div className="mist-auth-brand-copy">
        <h1 className="mist-h1">{uiText(BAMBOOK_BRAND.headline[0])}<br />{uiText(BAMBOOK_BRAND.headline[1])}</h1>
        <p>{BAMBOOK_BRAND.name} · {uiText(BAMBOOK_BRAND.description)}</p>
      </div>
    </div>
    <div className="mist-auth-panel">
      <div className="mist-auth-form">
        <h2 className="mist-h1 mist-auth-title">{uiText(firstLogin ? '首次登录，请先设置登录密码' : '密码已重置，请先修改登录密码')}</h2>
        {session.user?.email && <p className="mist-note" style={{ marginTop: -8 }}>{session.user.email}</p>}
        {logoutUnconfirmed && <Banner variant="notice" tone="warn" title={uiText('服务器退出未确认')} actions={<Button loading={session.signingOut} disabled={form.busy} onClick={() => void doLogout()}>{uiText('重试退出')}</Button>} />}
        {logoutErr && !logoutUnconfirmed && <Banner variant="notice" tone="bad" title={uiText('退出未完成')}>{logoutErr}</Banner>}
        {syncNotice && <Banner variant="notice" tone="warn" title={uiText('会话待同步')} actions={<Button loading={session.refreshing} onClick={() => void session.refresh().then(() => { if (mountedRef.current) setSyncNotice(''); }).catch(() => undefined)}>{uiText('刷新状态')}</Button>}>{syncNotice}</Banner>}
        {/* The forced-password route precedes the workbench status-card host. */}
        {form.error && <Banner variant="notice" tone="bad" title={uiText("未修改")}>{uiText(form.error)}</Banner>}
        {form.fields}
        <div className="mist-row" style={{ marginTop: 4 }}><Button type="submit" form={form.formId} variant="primary" loading={form.busy} disabled={session.signingOut} data-ai-sensitive="true">{uiText("修改并继续")}</Button><Button icon={LogOut} loading={session.signingOut} disabled={form.busy || session.signingOut} data-ai-sensitive="true" onClick={() => void doLogout()}>{uiText("退出登录")}</Button></div>
      </div>
    </div>
  </div>;
}

export function ChangePasswordRow() {
  useInterfaceLanguage();
  const toast = useToast(), session = useMistSession();
  const [open, setOpen] = React.useState(false);
  const { busy, error, reset, fields, formId, dirty } = usePasswordForm(async () => { unsaved.release(); toast('登录密码已修改，其他设备已退出登录'); setOpen(false); if (session.user?.mustChangePassword) await session.refresh(); }, '当前密码', session.sessionKey);
  const unsaved = useUnsavedGuard({ dirty: open && dirty });
  const requestClose = () => { if (busy) return; unsaved.guard(() => setOpen(false)); };
  React.useEffect(() => { setOpen(false); }, [session.sessionKey]);
  return <>
    <SettingRow title={uiText("登录密码")} control={<Button size="sm" icon={KeyRound} onClick={() => { reset(); setOpen(true); }}>{uiText("修改密码")}</Button>} />
    <Dialog open={open} onClose={requestClose} title={uiText("修改登录密码")} description={uiText("需要先验证当前密码；修改后其他设备上的登录会自动退出，当前设备保持登录。")}
      footer={<div className="mist-row"><Button type="submit" form={formId} variant="primary" loading={busy}>{uiText("确认修改")}</Button><Button disabled={busy} onClick={requestClose}>{uiText("取消")}</Button></div>}>
      {error && <Banner tone="bad" title={uiText("未修改")}>{uiText(error)}</Banner>}
      {fields}
    </Dialog>
    {unsaved.dialog}
  </>;
}

export function ChangeEmailRow() {
  useInterfaceLanguage();
  const formId = React.useId();
  const toast = useToast(), session = useMistSession();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false), [sending, setSending] = React.useState(false);
  const [error, setError] = React.useState(''), [info, setInfo] = React.useState('');
  const [currentPassword, setCurrentPassword] = React.useState('');
  const [newEmail, setNewEmail] = React.useState(''), [code, setCode] = React.useState('');
  const [cooldown, setCooldown] = React.useState(0);
  const busyRef = React.useRef(false), sendingRef = React.useRef(false), mountedRef = React.useRef(true);
  const epochRef = React.useRef(0), liveSessionRef = React.useRef(session.sessionKey);
  liveSessionRef.current = session.sessionKey;
  React.useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);

  React.useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setTimeout(() => setCooldown(c => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [cooldown]);

  const reset = () => { setCurrentPassword(''); setNewEmail(''); setCode(''); setError(''); setInfo(''); };
  React.useEffect(() => {
    epochRef.current += 1;
    busyRef.current = false;
    sendingRef.current = false;
    setOpen(false);
    setBusy(false);
    setSending(false);
    setCooldown(0);
    reset();
  }, [session.sessionKey]);

  const sendCode = async () => {
    if (sendingRef.current || busyRef.current || sending || cooldown > 0) return;
    const email = newEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setError('请先填写有效的新邮箱');
    if (email === (session.user?.email || '').toLowerCase()) return setError('新邮箱不能与当前邮箱相同');
    const boundEpoch = epochRef.current, boundSession = liveSessionRef.current;
    const isCurrent = () => mountedRef.current && epochRef.current === boundEpoch && liveSessionRef.current === boundSession;
    sendingRef.current = true; setSending(true); setError(''); setInfo('');
    try {
      const r = await sendVerificationCode(email, 'change_email');
      if (!isCurrent()) return;
      setInfo(r.message);
      setCooldown(Math.max(1, Math.ceil((r.cooldownMs || 60000) / 1000)));
    } catch (e: any) {
      if (!isCurrent()) return;
      setError(explain(e, '验证码发送失败，请稍后重试'));
      if (typeof e?.retryAfterMs === 'number' && e.retryAfterMs > 0) {
        setCooldown(Math.max(1, Math.ceil(e.retryAfterMs / 1000)));
      }
    } finally {
      if (epochRef.current === boundEpoch) {
        sendingRef.current = false;
        if (mountedRef.current) setSending(false);
      }
    }
  };

  const emailDirty = Boolean(open && (currentPassword || newEmail.trim() || code.trim()));
  const unsaved = useUnsavedGuard({ dirty: emailDirty });
  const requestClose = () => { if (busy || sending || sendingRef.current) return; unsaved.guard(() => setOpen(false)); };
  const submit = async () => {
    if (busyRef.current || busy || sendingRef.current || sending) return;
    const email = newEmail.trim().toLowerCase();
    if (!currentPassword) return setError('请填写当前密码');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setError('请填写有效的新邮箱');
    if (!code.trim()) return setError('请填写邮箱验证码');
    const boundEpoch = epochRef.current, boundSession = liveSessionRef.current;
    const isCurrent = () => mountedRef.current && epochRef.current === boundEpoch && liveSessionRef.current === boundSession;
    busyRef.current = true; setBusy(true); setError('');
    if (emailDirty) unsaved.release();
    try {
      let updatedEmail = '';
      try {
        updatedEmail = await changeEmail(currentPassword, email, code.trim());
        if (!isCurrent()) return;
        setOpen(false); reset();
        toast(ui`登录邮箱已换绑为 ${updatedEmail}`);
      } catch (e) {
        if (isCurrent()) { unsaved.restore(); setError(explain(e, '邮箱未换绑，请重试')); }
      }
      if (updatedEmail && isCurrent()) {
        try {
          await session.refresh();
        } catch {
          if (isCurrent()) toast('登录邮箱已换绑，但刷新会话未完成，请刷新页面', 'bad');
        }
      }
    } finally {
      if (epochRef.current === boundEpoch) {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    }
  };

  return <>
    <SettingRow title={uiText("登录邮箱")} description={session.user?.email} control={<Button size="sm" icon={Mail} onClick={() => { reset(); setOpen(true); }}>{uiText("换绑邮箱")}</Button>} />
    <Dialog open={open} onClose={requestClose} title={uiText("换绑登录邮箱")} description={uiText("需验证当前登录密码及新邮箱验证码。换绑后请使用新邮箱登录。")}
      footer={<div className="mist-row"><Button type="submit" form={formId} variant="primary" loading={busy} disabled={sending}>{uiText("确认换绑")}</Button><Button disabled={busy || sending} onClick={requestClose}>{uiText("取消")}</Button></div>}>
      {error && <Banner tone="bad" title={uiText("未换绑")}>{uiText(error)}</Banner>}
      {info && <Banner tone="ok" title={uiText("验证码已发送")}>{uiText(info)}</Banner>}
      <form id={formId} onSubmit={e => { e.preventDefault(); void submit(); }}><FormGrid>
        <Field label={uiText("当前密码")} required full><TextInput type="password" autoComplete="current-password" value={currentPassword} disabled={busy || sending} onChange={e => setCurrentPassword(e.target.value)} /></Field>
        <Field label={uiText("新邮箱")} required full group>
          <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 180px', minWidth: 0 }}>
              <TextInput aria-label={uiText("新邮箱")} type="email" autoComplete="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={newEmail} disabled={busy || sending} onChange={e => setNewEmail(e.target.value)} placeholder="name@company.com" />
            </div>
            <Button type="button" size="sm" disabled={busy || sending || cooldown > 0} loading={sending} data-ai-sensitive="true" onClick={() => void sendCode()}>
              {cooldown > 0 ? `${cooldown}s` : uiText('发送验证码')}
            </Button>
          </div>
        </Field>
        <Field label={uiText("邮箱验证码")} required full><TextInput value={code} maxLength={6} inputMode="numeric" autoComplete="one-time-code" disabled={busy || sending} onChange={e => setCode(e.target.value)} placeholder={uiText('输入 6 位验证码')} /></Field>
      </FormGrid></form>
    </Dialog>
    {unsaved.dialog}
  </>;
}

/** 设置 · 安全：退出所有设备（含当前设备），用于设备丢失或怀疑密码外泄。 */
export function LogoutAllRow() {
  useInterfaceLanguage();
  const session = useMistSession();
  const [open, setOpen] = React.useState(false), [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
  const busyRef = React.useRef(false), mountedRef = React.useRef(true);
  const epochRef = React.useRef(0), liveSessionRef = React.useRef(session.sessionKey);
  liveSessionRef.current = session.sessionKey;
  React.useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  React.useEffect(() => {
    epochRef.current += 1;
    busyRef.current = false;
    setOpen(false);
    setBusy(false);
    setError('');
  }, [session.sessionKey]);
  const submit = async () => {
    if (busyRef.current || busy) return;
    const boundEpoch = epochRef.current, boundSession = liveSessionRef.current;
    const isCurrent = () => mountedRef.current && epochRef.current === boundEpoch && liveSessionRef.current === boundSession;
    busyRef.current = true; setBusy(true); setError('');
    try {
      await logoutAllSessions();
      if (isCurrent()) setOpen(false);
    } catch (e) {
      if (isCurrent()) setError(explain(e, '未能退出所有设备，请重试'));
    } finally {
      if (epochRef.current === boundEpoch) {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    }
  };
  return <>
    <SettingRow title={uiText("退出所有设备")} control={<Button size="sm" icon={MonitorSmartphone} onClick={() => { setError(''); setOpen(true); }}>{uiText("退出所有设备")}</Button>} />
    <Dialog open={open} onClose={() => !busy && setOpen(false)} tone="bad" title={uiText("退出所有设备")} description={uiText("确认后所有设备都会退出登录，包括当前设备。")}
      footer={<div className="mist-row"><Button variant="danger" loading={busy} onClick={() => void submit()}>{uiText("确认退出")}</Button><Button disabled={busy} onClick={() => setOpen(false)}>{uiText("取消")}</Button></div>}>
      {error && <Banner tone="bad" title={uiText("未完成")}>{uiText(error)}</Banner>}
    </Dialog>
  </>;
}
