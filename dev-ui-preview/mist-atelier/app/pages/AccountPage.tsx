import React from 'react';
import { History, Link2, LogOut, Palette, Shield, User } from 'lucide-react';
import { View } from '../../../../types';
import { Button, Card, FormSection, KeyValue, MistPage, PageHeader, SettingRow, VerticalSteps, useToast } from '../../../../components/mist';
import { interfaceLocale, uiText, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { mapAuthErrorMessage } from '../../../../services/authService';
import { useMistSession } from '../runtime/auth';
import { useMistWorkspace } from '../runtime/workspace';
import { useOrganizationContext } from '../runtime/organizationContext';
import { useNav } from '../nav';
import { AvatarSettingRow } from './AvatarStudio';
import { ChangeEmailRow, ChangePasswordRow, LogoutAllRow } from './ChangePassword';
import { DeviceAppearance } from './DeviceAppearance';
import { ManualLink } from './ManualLink';
import { AgentAuditHistory } from './AgentAuditHistory';
import {AgentConnections} from './AgentConnections';
import {AgentIdentities} from './AgentIdentities';

export function AccountPage() {
  useInterfaceLanguage();
  const session = useMistSession(), { state,workspace } = useMistWorkspace(), organization = useOrganizationContext(), nav = useNav(), toast = useToast();
  const logoutBusyRef = React.useRef(false), switchBusyRef = React.useRef(false), mountedRef = React.useRef(true);
  React.useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const requested = nav?.route.section;
  const canOpenAssistant = !session.canAccessView || session.canAccessView(View.Assistant);
  // 旧链接：长期 Agent 的任务已移入小竹页。
  React.useEffect(()=>{if(requested==='agents'&&canOpenAssistant)nav?.go('assistant',nav.route.id,{section:'tasks'});},[requested,canOpenAssistant,nav]);
  const section = requested === 'appearance' || requested === 'security' || ((requested === 'activity' || requested === 'connections') && workspace?.id) ? requested : 'profile';
  const user = session.user;
  if (!user) return null;
  const handleLogout = async () => {
    if (logoutBusyRef.current || session.signingOut) return;
    logoutBusyRef.current = true;
    try {
      await session.logout();
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : '';
      if (session.logoutUnconfirmed || message.startsWith('服务器退出未确认')) return;
      if (mountedRef.current) toast(mapAuthErrorMessage(failure, '退出登录失败，请重试'), 'bad');
    } finally {
      logoutBusyRef.current = false;
    }
  };
  const handleSwitchLocalProfile = async (profileId: string) => {
    if (switchBusyRef.current || session.signingIn || !session.selectLocalProfile) return;
    switchBusyRef.current = true;
    try {
      await session.selectLocalProfile(profileId);
    } catch (failure) {
      if (mountedRef.current) toast(failure instanceof Error ? failure.message : '身份切换未完成', 'bad');
    } finally {
      switchBusyRef.current = false;
    }
  };
  return <MistPage width="narrow">
    <PageHeader title={uiText('我的账号')} />
    <div className="mist-wizard">
      <VerticalSteps mode="page" current={section} onSelect={value => nav?.go('account', undefined, { section: value })} steps={[
        { id: 'profile', label: '个人资料', icon: User, guideKey: 'account.section.profile' },
        { id: 'appearance', label: '外观与语言', icon: Palette, guideKey: 'account.section.appearance' },
        { id: 'security', label: '安全', icon: Shield, guideKey: 'account.section.security' },
        ...(workspace?.id?[{id:'activity',label:'Agent 操作记录',icon:History,guideKey:'account.section.activity'}]:[]),
        ...(workspace?.id?[{id:'connections',label:'Agent 连接',icon:Link2,guideKey:'account.section.connections'}]:[]),
      ]} />
      <Card>
        {section === 'profile' && <FormSection title={uiText('个人资料')}>
          {!session.localMode && <AvatarSettingRow />}
          <KeyValue items={[
            { label: '姓名', value: user.displayName || '—' }, { label: '工作邮箱', value: user.email || '—' },
            ...(user.platformRole === 'platform_admin' ? [] : [
            { label: '公司', value: state?.settings.companyProfile?.legalName || user.company?.name || '—' }, { label: '部门', value: (user.department || (user.company?.name ? uiText('公司顶层') : '—')) + (user.isDepartmentHead ? uiText('（部门主管）') : '') },
            { label: '小组', value: organization.loading ? uiText('正在读取') : organization.error ? uiText('读取失败') : organization.teams.map(team => team.name).join(interfaceLocale() === 'en-US' ? ', ' : '、') || uiText('未加入小组') },
            ]),
          ]} />
          {organization.error && <Button onClick={organization.retry}>{uiText('重新读取')}</Button>}
          <SettingRow title={uiText('使用手册')} control={<ManualLink variant="button" />} />
          {!session.localMode && <SettingRow title={uiText('当前设备')} control={<Button icon={LogOut} loading={session.signingOut} disabled={session.signingOut} data-ai-sensitive="true" onClick={() => void handleLogout()}>{uiText('退出登录')}</Button>} />}
          {session.localMode && <div className="mist-row" data-wrap>{session.localProfiles?.map(profile => <Button key={profile.id} aria-pressed={profile.id === user.id} disabled={session.signingIn} data-ai-sensitive="true" onClick={() => void handleSwitchLocalProfile(profile.id)}>{profile.title ? `${profile.name} · ${profile.title}` : profile.name}</Button>)}</div>}
        </FormSection>}
        {section === 'appearance' && <FormSection title={uiText('外观与语言')}><DeviceAppearance /></FormSection>}
        {section==='activity'&&<FormSection title={uiText('Agent 操作记录')}><AgentAuditHistory/></FormSection>}
        {section==='connections'&&<FormSection title={uiText('Agent 连接')}><AgentConnections/><AgentIdentities/></FormSection>}
        {section === 'security' && <FormSection title={uiText('安全')}>
          {!session.localMode && <><ChangePasswordRow /><ChangeEmailRow />
            <SettingRow title={uiText('当前设备')} control={<Button icon={LogOut} loading={session.signingOut} disabled={session.signingOut} data-ai-sensitive="true" onClick={() => void handleLogout()}>{uiText('退出登录')}</Button>} />
            <LogoutAllRow />
          </>}
          {session.localMode && <Button loading={session.refreshing} data-ai-sensitive="true" onClick={() => void session.refresh()}>{uiText('重新进入本地身份')}</Button>}
        </FormSection>}
      </Card>
    </div>
  </MistPage>;
}
