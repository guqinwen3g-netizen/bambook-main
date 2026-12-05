import { uiText, ui } from '../../../../services/interfaceLanguage';
/** 设置 · 安全：修改当前账号登录密码（服务器 /auth/change-password 校验当前密码）；管理员重置密码后的强制改密页。 */
import React from 'react';
import { KeyRound, LogOut, MonitorSmartphone } from 'lucide-react';
import { BAMBOOK_BRAND } from '../../../../server/src/shared/brand';
import { Banner, Button, Dialog, Field, FormGrid, MistMark, MistWordmark, SettingRow, TextInput, useToast } from '../../../../components/mist';
import { changePassword, logoutAllSessions } from '../../../../services/authService';
import { useMistSession } from '../runtime/auth';
import { passwordOk } from '../runtime/passwordRule';

const MIN = 8;
function explain(error: unknown) {
  const text = error instanceof Error ? error.message : '';
  if (/incorrect|INVALID_CREDENTIALS/i.test(text)) return '当前密码不正确';
  if (/Not logged in|expired|UNAUTHORIZED/i.test(text)) return '登录已失效，请重新登录后再修改';
  if (/at least|WEAK_PASSWORD|至少 8 个字符/i.test(text)) return `新密码须包含字母和数字，至少 ${MIN} 位`;
  return text && !/HTTP|failed/i.test(text) ? text : '密码未修改，请重试';
}

function usePasswordForm(onDone: () => void | Promise<void>, currentLabel = '当前密码') {
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
  const [current, setCurrent] = React.useState(''), [next, setNext] = React.useState(''), [confirm, setConfirm] = React.useState('');
  const reset = () => { setCurrent(''); setNext(''); setConfirm(''); setError(''); };
  const submit = async () => {
    if (busy) return;
    if (!current) return setError('请填写' + currentLabel);
    if (!passwordOk(next)) return setError(`新密码须包含字母和数字，至少 ${MIN} 位`);
    if (next === current) return setError('新密码不能与' + currentLabel + '相同');
    if (next !== confirm) return setError('两次输入的新密码不一致');
    setBusy(true); setError('');
    try { await changePassword(current, next); reset(); await onDone(); }
    catch (e) { setError(explain(e)); }
    finally { setBusy(false); }
  };
  const fields = <form onSubmit={e => { e.preventDefault(); void submit(); }}><FormGrid>
    <Field label={uiText(currentLabel)} required full><TextInput type="password" autoComplete="current-password" value={current} disabled={busy} onChange={e => setCurrent(e.target.value)} /></Field>
    <Field label={uiText("新密码")} required hint={ui`至少 ${MIN} 位`}><TextInput type="password" autoComplete="new-password" value={next} disabled={busy} onChange={e => setNext(e.target.value)} /></Field>
    <Field label={uiText("确认新密码")} required><TextInput type="password" autoComplete="new-password" value={confirm} disabled={busy} onChange={e => setConfirm(e.target.value)} /></Field>
  </FormGrid></form>;
  return { busy, error, reset, submit, fields };
}

/** 首次登录（初始密码）或管理员重置密码后：改密前不进入工作台。 */
export function ForcedPasswordChangePage() {
  const session = useMistSession(), toast = useToast();
  const firstLogin = session.user?.passwordChangeReason === 'initial';
  const form = usePasswordForm(async () => { toast('登录密码已修改'); await session.refresh(); }, firstLogin ? '初始密码' : '临时密码');
  return <div className="mist-auth">
    <div className="mist-auth-brand">
      <MistMark className="mist-hero-ring" />
      <div className="mist-brand" style={{ padding: 0 }}><MistMark /><MistWordmark /></div>
      <div className="mist-auth-brand-copy">
        <h1 className="mist-h1">{BAMBOOK_BRAND.headline[0]}<br />{BAMBOOK_BRAND.headline[1]}</h1>
        <p>{BAMBOOK_BRAND.name} · {BAMBOOK_BRAND.description}</p>
      </div>
    </div>
    <div className="mist-auth-panel">
      <div className="mist-auth-form">
        <h2 className="mist-h1 mist-auth-title">{uiText(firstLogin ? '首次登录，请先设置登录密码' : '密码已重置，请先修改登录密码')}</h2>
        {session.user?.email && <p className="mist-note" style={{ marginTop: -8 }}>{session.user.email}</p>}
        {/* The forced-password route precedes the workbench status-card host. */}
        {form.error && <Banner variant="notice" tone="bad" title={uiText("未修改")}>{form.error}</Banner>}
        {form.fields}
        <div className="mist-row" style={{ marginTop: 4 }}><Button variant="primary" loading={form.busy} onClick={() => void form.submit()}>{uiText("修改并继续")}</Button><Button icon={LogOut} disabled={form.busy} onClick={() => void session.logout()}>{uiText("退出登录")}</Button></div>
      </div>
    </div>
  </div>;
}

export function ChangePasswordRow() {
  const toast = useToast(), session = useMistSession();
  const [open, setOpen] = React.useState(false);
  const { busy, error, reset, submit, fields } = usePasswordForm(async () => { toast('登录密码已修改，其他设备已退出登录'); setOpen(false); if (session.user?.mustChangePassword) await session.refresh(); });
  return <>
    <SettingRow title={uiText("登录密码")} control={<Button size="sm" icon={KeyRound} onClick={() => { reset(); setOpen(true); }}>{uiText("修改密码")}</Button>} />
    <Dialog open={open} onClose={() => !busy && setOpen(false)} title={uiText("修改登录密码")} description={uiText("需要先验证当前密码；修改后其他设备上的登录会自动退出，当前设备保持登录。")}
      footer={<div className="mist-row"><Button variant="primary" loading={busy} onClick={() => void submit()}>{uiText("确认修改")}</Button><Button disabled={busy} onClick={() => setOpen(false)}>{uiText("取消")}</Button></div>}>
      {error && <Banner tone="bad" title={uiText("未修改")}>{uiText(error)}</Banner>}
      {fields}
    </Dialog>
  </>;
}

/** 设置 · 安全：退出所有设备（含当前设备），用于设备丢失或怀疑密码外泄。 */
export function LogoutAllRow() {
  const [open, setOpen] = React.useState(false), [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
  const submit = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try { await logoutAllSessions(); setOpen(false); }
    catch (e) { setError(explain(e) === '密码未修改，请重试' ? '未能退出所有设备，请重试' : explain(e)); }
    finally { setBusy(false); }
  };
  return <>
    <SettingRow title={uiText("退出所有设备")} control={<Button size="sm" icon={MonitorSmartphone} onClick={() => { setError(''); setOpen(true); }}>{uiText("退出所有设备")}</Button>} />
    <Dialog open={open} onClose={() => !busy && setOpen(false)} tone="bad" title={uiText("退出所有设备")} description={uiText("确认后所有设备都会退出登录，包括当前设备。")}
      footer={<div className="mist-row"><Button variant="primary" loading={busy} onClick={() => void submit()}>{uiText("确认退出")}</Button><Button disabled={busy} onClick={() => setOpen(false)}>{uiText("取消")}</Button></div>}>
      {error && <Banner tone="bad" title={uiText("未完成")}>{uiText(error)}</Banner>}
    </Dialog>
  </>;
}
