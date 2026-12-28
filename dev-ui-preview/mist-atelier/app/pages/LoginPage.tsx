import { uiText, ui, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
/**
 * T12 登录模板 —— 对应：Login.tsx / Register.tsx。左侧品牌（雾蓝 shell + 标志），右侧画布表单。
 */
import React from 'react';
import { BAMBOOK_BRAND } from '../../../../server/src/shared/brand';
import { ArrowRight, KeyRound, Mail } from 'lucide-react';
import { MistMark, MistWordmark } from '../../../../components/mist/MistMark';
import { Checkbox, Field, PasswordInput, TextInput } from '../../../../components/mist/form';
import { Banner, Button, TextLink } from '../../../../components/mist/primitives';
import { useNav } from '../nav';
import { useMistSession } from '../runtime/auth';
import { mapAuthErrorMessage } from '../../../../services/authService';

/** entry=platform：Sylway 平台管理入口，只接受平台账号；默认是公司登录入口。 */
export function LoginPage({ entry = 'company', onWorkspaceIntent }: { entry?: 'company' | 'platform'; onWorkspaceIntent?: () => void }) {
  useInterfaceLanguage();
  const platform = entry === 'platform';
  const { go, route } = useNav();
  const session = useMistSession();
  // 注册完成后带回邮箱（route.id），免得重新输入。
  const [email, setEmail] = React.useState(() => typeof route?.id === 'string' && route.id.includes('@') ? route.id : '');
  const [pw, setPw] = React.useState('');
  const [remember, setRemember] = React.useState(true);
  const busy = session.signingIn||session.signingOut;
  const [cooldown, setCooldown] = React.useState(0);
  const cooldownTimer = React.useRef<number | undefined>(undefined);
  const mounted = React.useRef(true);
  const submitting = React.useRef(false);
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; window.clearInterval(cooldownTimer.current); }; }, []);
  const [err, setErr] = React.useState('');
  // 同一账号属于多家公司时，先让用户选择本次进入哪一家。
  const [companies, setCompanies] = React.useState<Array<{ id: string; name: string; slug: string; jobTitle?: string | null }>>([]);
  const [pendingCompanyId, setPendingCompanyId] = React.useState<string | null>(null);
  const backToPassword = () => { setCompanies([]); setPendingCompanyId(null); setErr(''); session.clearError(); };
  const doLogin = async (companyId?: string) => {
    if (submitting.current || busy || cooldown > 0 || session.status === 'loading') return;
    submitting.current = true; setPendingCompanyId(companyId ?? null); setErr(''); session.clearError();
    try {
      const user = await session.login(email.trim(), pw, {
        remember,
        entry,
        ...(companyId ? { companyId } : {}),
      });
      if (mounted.current) { setPw(''); setCompanies([]); go(platform ? 'platform-admin' : 'cockpit'); }
    } catch (failure: any) {
      if (!mounted.current) return;
      if (failure?.code === 'COMPANY_SELECTION_REQUIRED' && Array.isArray(failure.companies)) {
        setCompanies(failure.companies); setErr(''); return;
      }
      if (failure?.code === 'INVALID_CREDENTIALS') { setPw(''); setCompanies([]); }
      setErr(mapAuthErrorMessage(failure, '登录失败，请稍后重试'));
      if (typeof failure?.retryAfterMs === 'number' && failure.retryAfterMs > 0) {
        setCooldown(Math.max(1, Math.ceil(failure.retryAfterMs / 1000)));
        window.clearInterval(cooldownTimer.current);
        cooldownTimer.current = window.setInterval(() => setCooldown(value => {
          if (value <= 1) { window.clearInterval(cooldownTimer.current); return 0; }
          return value - 1;
        }), 1000);
      }
    } finally { submitting.current = false; if (mounted.current) setPendingCompanyId(null); }
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting.current || busy || cooldown > 0 || session.status === 'loading') return;
    if (!email.trim()) { setErr('请输入工作邮箱'); return; }
    if (!pw) { setErr('请输入密码'); return; }
    onWorkspaceIntent?.();
    await doLogin();
  };
  const shownError = err || session.error;
  const logoutError=shownError?.startsWith('服务器退出未确认');
  const logoutUnconfirmed=session.logoutUnconfirmed===true||logoutError;
  const errorNode = shownError&&!logoutError ? <span id="mist-login-error" role="alert">{shownError}</span> : undefined;
  return (
    <div className="mist-auth">
      <div className="mist-auth-brand">
        <MistMark className="mist-hero-ring" />
        <div className="mist-brand" style={{ padding: 0 }}><MistMark /><MistWordmark /></div>
        <div className="mist-auth-brand-copy">
          <h1 className="mist-h1">{uiText(BAMBOOK_BRAND.headline[0])}<br />{uiText(BAMBOOK_BRAND.headline[1])}</h1>
          <p>{BAMBOOK_BRAND.name} · {uiText(BAMBOOK_BRAND.description)}</p>
        </div>
      </div>
      <div className="mist-auth-panel">
        <form className="mist-auth-form" aria-label={uiText("登录")} onSubmit={submit}>
          {logoutUnconfirmed&&<Banner tone="warn" title={uiText('服务器退出未确认')} actions={<Button loading={session.signingOut} disabled={busy} onClick={()=>{setErr('');void session.logout().catch(()=>undefined);}}>{uiText('重试退出')}</Button>}/>}
          {companies.length > 0 ? (<>
            <div><h2 className="mist-h1" style={{ fontSize: 28 }}>{uiText("选择公司")}</h2><p className="mist-sub" style={{ marginTop: 6 }}>{uiText("请选择本次登录的公司。")}</p></div>
            {shownError && !logoutError && <Banner tone="bad" title={uiText('登录未完成')}><span id="mist-login-error" role="alert">{shownError}</span></Banner>}
            {cooldown > 0 && <p className="mist-note" role="status">{uiText(`请稍候 ${cooldown}s`)}</p>}
            <div style={{ display: 'grid', gap: 8 }}>
              {companies.map(company => {
                const companyLoading = pendingCompanyId === company.id;
                const companyDisabled = busy || cooldown > 0 || session.status === 'loading';
                return (
                  <Button key={company.id} size="lg" block loading={companyLoading} onClick={() => void doLogin(company.id)} disabled={companyDisabled} iconRight={companyLoading || busy ? undefined : ArrowRight}>
                    <span>{company.name}</span>
                  </Button>
                );
              })}
            </div>
            <div className="mist-row"><TextLink onClick={backToPassword} disabled={busy}>{uiText("返回重新登录")}</TextLink></div>
          </>) : (<>
          <div><h2 className="mist-h1" style={{ fontSize: 28 }}>{uiText(platform ? "平台管理" : "登录")}</h2></div>
          <Field label={uiText("工作邮箱")}><TextInput icon={Mail} type="email" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={email} onChange={e => setEmail(e.target.value)} disabled={busy} required /></Field>
          <Field label={uiText("密码")} error={errorNode}><PasswordInput icon={KeyRound} autoComplete="current-password" value={pw} onChange={event => {
            const value = event.target.value;
            if (!pw && value) onWorkspaceIntent?.();
            setPw(value);
          }} placeholder={uiText("输入密码")} disabled={busy} aria-invalid={!!errorNode} aria-describedby={errorNode ? "mist-login-error" : undefined} /></Field>
          <div className="mist-row"><Checkbox checked={remember} onChange={setRemember} disabled={busy} label={uiText("保持登录")} /><span className="mist-spacer" /><TextLink disabled={busy} title={uiText("找回密码")} onClick={()=>go('account-recovery')}>{uiText("找回密码")}</TextLink></div>
          <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={busy || cooldown > 0 || session.status === 'loading'} iconRight={busy ? undefined : ArrowRight}>{uiText(cooldown > 0 ? `请稍候 ${cooldown}s` : '登录')}</Button>
          {!platform && <p className="mist-auth-switch"><TextLink disabled={busy} onClick={() => go('register')}>{uiText("账户开通")}</TextLink></p>}
          </>)}
        </form>
      </div>
    </div>
  );
}
