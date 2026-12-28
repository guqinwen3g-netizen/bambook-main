import React from 'react';
import { loginEntryForHost, publicEntryForHost } from '../../../server/src/shared/bambookPublicOrigins';
import { BAMBOOK_BRAND } from '../../../server/src/shared/brand';
import { uiText, useInterfaceLanguage } from '../../../services/interfaceLanguage';
import { MistMark, MistWordmark } from '../../../components/mist/MistMark';
import { Banner, Button } from '../../../components/mist/primitives';
import { Nav, type NavCtx } from './nav';
import { WorkspaceLoading } from './PageLoading';
import { LoginPage } from './pages/LoginPage';
import { loadWithTransientRetry } from './runtime/chunkRecovery';
import { useMistSession, type MistSession } from './runtime/auth';
import { getAuthState } from '../../../services/authService';

const AccountAccessPage = React.lazy(() => loadWithTransientRetry(() => import('./pages/AccountAccessPage')).then(m => ({ default: m.AccountAccessPage })));
const ForcedPasswordChangePage = React.lazy(() => loadWithTransientRetry(() => import('./pages/ChangePassword')).then(m => ({ default: m.ForcedPasswordChangePage })));
const RegisterPage = React.lazy(() => loadWithTransientRetry(() => import('./pages/RegisterPage')).then(m => ({ default: m.RegisterPage })));

type Mode = 'account-access' | 'register' | 'loading' | 'connection' | 'login' | 'password';

export function publicEntryMode(view: string, session: MistSession): Mode | undefined {
  if (['account-access', 'account-recovery', 'platform-recovery'].includes(view)) return 'account-access';
  if (view === 'register' && publicEntryForHost(location.host) !== 'platform') return 'register';
  if (session.status === 'loading') return 'loading';
  if (session.status === 'anonymous' && (session.localMode || session.connectionModeUnverified)) return 'connection';
  if (session.status === 'anonymous' || view === 'login' || view === 'platform-login') return 'login';
  if (!session.localMode && session.user?.mustChangePassword) return 'password';
}

export function PublicEntry({ mode, nav, warmWorkspace, previousIdentity }: { mode: Mode; nav: NavCtx; warmWorkspace?: () => void; previousIdentity?: { userId: string; companyId?: string } | null }) {
  useInterfaceLanguage();
  const session = useMistSession();
  const { route, go } = nav;
  if (mode === 'account-access') return <Nav.Provider value={nav}><React.Suspense fallback={<WorkspaceLoading />}><AccountAccessPage key={route.view}/></React.Suspense></Nav.Provider>;
  if (mode === 'register') return <Nav.Provider value={nav}><React.Suspense fallback={<WorkspaceLoading />}><RegisterPage/></React.Suspense></Nav.Provider>;
  if (mode === 'loading') return null;
  if (mode === 'connection') return <div className="mist-auth">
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
        <h2 className="mist-h1 mist-auth-title">{uiText("公司连接待核对")}</h2>
        <p className="mist-note" style={{ marginTop: -8 }}>{uiText(session.localMode ? '本地工作身份由本机服务提供，无需输入旧账号密码。' : '暂时无法确认当前公司，请重新连接后继续。')}</p>
        <Banner variant="status" tone="warn" title={uiText("连接状态")}>{session.error || uiText('暂时无法读取公司会话，请重新连接。')}</Banner>
        <div className="mist-row"><Button variant="primary" loading={session.refreshing} onClick={() => void session.refresh()}>{uiText(session.localMode ? '重新进入本地身份' : '重新连接公司')}</Button></div>
      </div>
    </div>
  </div>;
  if (mode === 'login') {
    // 平台管理入口与公司登录分开：platform-* 地址只显示平台登录。
    const platformEntry = loginEntryForHost(location.host, route.view) === 'platform';
    const loginGo = (view: string, id?: string) => {
      if (view === 'cockpit' && !['login', 'platform-admin', 'platform-login'].includes(route.view)) {
        if (previousIdentity && route.view !== 'account') {
          const currentUser = getAuthState().user ?? session.user;
          const sameIdentity = Boolean(
            currentUser?.id
            && currentUser.id === previousIdentity.userId
            && (currentUser.companyId || undefined) === (previousIdentity.companyId || undefined),
          );
          if (sameIdentity) go(route.view, route.id, route);
          else (go as (v: string, id?: string, t?: Record<string, unknown>, o?: { replace?: boolean }) => void)('cockpit', undefined, {}, { replace: true });
        } else {
          go(route.view, route.id, route);
        }
      } else go(view, id);
    };
    return <Nav.Provider value={{ ...nav, go: loginGo }}><LoginPage key={platformEntry ? 'platform' : 'company'} entry={platformEntry ? 'platform' : 'company'} onWorkspaceIntent={warmWorkspace} /></Nav.Provider>;
  }
  return <React.Suspense fallback={<WorkspaceLoading />}><ForcedPasswordChangePage /></React.Suspense>;
}
