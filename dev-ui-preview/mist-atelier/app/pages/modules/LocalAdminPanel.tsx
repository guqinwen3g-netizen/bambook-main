import { uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** T10 local company settings. Saves exclusively through the active Mist workspace. */
import React from 'react';
import { Building2, FolderOpen, Landmark, Laptop, Sparkles } from 'lucide-react';
import { FormFooter,
  Banner, Button, Card, EmptyState, Field, FormGrid, FormSection, KeyValue, MistPage,
  PageHeader, Pill, Skeleton, TextInput, VerticalSteps, useToast,
} from '../../../../../components/mist';
import { PageNavigationGuardContext, type PageNavigationGuard } from '../../../../../components/mist/pageNavigation';
import type { MistCompanyProfile, MistSettings } from '../../../../../server/src/shared/mistWorkspace';
import { COMPANY_FIELDS, EMPTY_COMPANY, EXPORT_FIELDS } from '../CompanyProfileSection';
import { useMistSession } from '../../runtime/auth';
import { useMistWorkspace } from '../../runtime/workspace';
import { AiSubscriptionPanel } from './AiSubscriptionPanel';
import { PlatformAiProvidersPanel } from './PlatformAiProviders';
import { FailureNotice } from '../../runtime/FailureNotice';
import { useUnsavedGuard } from './useUnsavedGuard';

/** 与系统设置共用同一份 Mist 公司资料字段定义。 */
export type LocalCompanyProfile = MistCompanyProfile;

type LocalSettings = MistSettings & { companyProfile?: LocalCompanyProfile };
type WorkspaceDetails = Pick<MistSettings, 'workspaceName' | 'profileName' | 'profileEmail'>;
type DraftValues = WorkspaceDetails & Required<LocalCompanyProfile>;
type DraftKey = keyof DraftValues;
type RevisionToken = { scope: string; epoch: number; expectedRevision: number | undefined };
const validRevision = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

function readDraft(settings?: LocalSettings): DraftValues {
  return {
    workspaceName: settings?.workspaceName ?? '',
    profileName: settings?.profileName ?? '',
    profileEmail: settings?.profileEmail ?? '',
    ...EMPTY_COMPANY,
    ...settings?.companyProfile,
  };
}

export function validateLocalCompanyDraft(input: WorkspaceDetails & LocalCompanyProfile): string {
  const values = { ...EMPTY_COMPANY, ...input };
  if (!values.workspaceName.trim() || values.workspaceName.trim().length > 120) return uiText('公司名称须为1至120字');
  if (!values.profileName.trim() || values.profileName.trim().length > 120) return uiText('显示姓名须为1至120字');
  const profileKeys = Object.keys(EMPTY_COMPANY) as Array<keyof LocalCompanyProfile>;
  if (profileKeys.some(key => values[key].trim()) && !values.legalName.trim() && !values.englishName.trim()) return uiText('请填写中文或英文公司抬头');
  for (const key of profileKeys) {
    const limit = key.toLowerCase().includes('address') ? 500 : 240;
    const fieldLabel = [...COMPANY_FIELDS, ...EXPORT_FIELDS].find(field => field.key === key)?.label ?? '';
    if (values[key].length > limit) return ui`${uiText(fieldLabel)}不能超过${limit}字`;
  }
  for (const [key, label] of [['email', '公司联系邮箱'], ['profileEmail', '显示邮箱']] as const) {
    if (values[key].trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values[key].trim())) return ui`${uiText(label)}格式不正确`;
  }
  if (values.defaultCurrency.trim() && !/^[A-Z]{3}$/.test(values.defaultCurrency.trim().toUpperCase())) return uiText('常用结算币种须为三位英文字母');
  return '';
}

/** embedded：嵌在公司管理“本机设置”分区，只放本机身份、本地模式说明与平台 AI；公司资料统一在“公司资料”分区维护。 */
export function LocalAdminPanel({ embedded = false }: { embedded?: boolean } = {}) {
  useInterfaceLanguage();
  const workspace = useMistWorkspace();
  const session = useMistSession();
  const toast = useToast();
  const localMode = (session as { localMode?: boolean }).localMode === true;
  const scope = `${session.sessionKey || session.user?.id || ''}\0${workspace.workspace?.id ?? ''}`;
  const renderedRevision = validRevision(workspace.workspace?.revision);
  const currentScope = React.useRef(scope);
  const scopeEpochRef = React.useRef(0);
  const mounted = React.useRef(true);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const draftRevisionRef = React.useRef<RevisionToken | null>(null);
  const savingRef = React.useRef(false);
  const recoveringRef = React.useRef(false);
  const recoverSeq = React.useRef(0);
  const dirty = React.useRef(new Set<DraftKey>());
  const [isDirty, setIsDirty] = React.useState(false);
  const hasDirty = localMode && isDirty;
  const unsaved = useUnsavedGuard({ dirty: hasDirty });
  const dirtyRef = React.useRef(hasDirty);
  const unsavedReleaseRef = React.useRef(unsaved.release);
  const unsavedRestoreRef = React.useRef(unsaved.restore);
  const [section, setSection] = React.useState('company');
  const parentRegisterGuard = React.useContext(PageNavigationGuardContext);
  const aiChildGuardsRef = React.useRef<PageNavigationGuard[]>([]);
  const registerAiChildGuard = React.useCallback((guard: PageNavigationGuard) => {
    aiChildGuardsRef.current.push(guard);
    const unregisterParent = parentRegisterGuard?.(guard);
    return () => {
      aiChildGuardsRef.current = aiChildGuardsRef.current.filter(g => g !== guard);
      unregisterParent?.();
    };
  }, [parentRegisterGuard]);
  const selectSection = React.useCallback((next: string) => {
    if (next === section) return;
    if (section === 'ai') {
      for (let i = aiChildGuardsRef.current.length - 1; i >= 0; i--) {
        const g = aiChildGuardsRef.current[i]!;
        if (!g.isActive || g.isActive()) { g(() => setSection(next)); return; }
      }
    }
    setSection(next);
  }, [section]);
  const [error, setError] = React.useState<{ kind: 'validation' } | { kind: 'message'; text: string } | { kind: 'fallback'; key: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [draft, setDraft] = React.useState<{ scope: string; values: DraftValues }>(() => ({ scope, values: readDraft(workspace.state?.settings) }));

  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      savingRef.current = false;
      recoverSeq.current += 1;
      recoveringRef.current = false;
    };
  }, []);
  React.useLayoutEffect(() => {
    unsavedReleaseRef.current = unsaved.release;
    unsavedRestoreRef.current = unsaved.restore;
    if (currentScope.current !== scope) {
      if (hasDirty) unsavedReleaseRef.current();
      dirtyRef.current = false;
      currentScope.current = scope;
      scopeEpochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      draftRevisionRef.current = null;
      renderedRevisionRef.current = renderedRevision;
      dirty.current.clear();
      setIsDirty(false);
      savingRef.current = false;
      recoverSeq.current += 1;
      recoveringRef.current = false;
      setBusy(false);
      setError(null);
      setDraft({ scope, values: readDraft(workspace.state?.settings) });
      return;
    }
    dirtyRef.current = hasDirty;
    renderedRevisionRef.current = renderedRevision;
    if (ackRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision >= ackRevisionRef.current) {
      ackRevisionRef.current = undefined;
    }
    if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
  }, [scope, renderedRevision, hasDirty, unsaved.release, unsaved.restore]);
  const captureRevision = (): RevisionToken => {
    const live = renderedRevisionRef.current;
    const ack = ackRevisionRef.current;
    const consumed = consumedRevisionRef.current;
    let expectedRevision: number | undefined;
    if (ack !== undefined && (consumed === undefined || ack > consumed)) {
      expectedRevision = live !== undefined && live > ack ? live : ack;
    } else if (consumed !== undefined) {
      expectedRevision = live !== undefined && live > consumed ? live : undefined;
    } else {
      expectedRevision = live;
    }
    return { scope: currentScope.current, epoch: scopeEpochRef.current, expectedRevision };
  };
  const isTokenCurrent = (token: RevisionToken) =>
    mounted.current && currentScope.current === token.scope && scopeEpochRef.current === token.epoch;
  const runWithLock = async (command: Parameters<typeof workspace.run>[0], token: RevisionToken) => {
    const consumed = consumedRevisionRef.current;
    const effectiveRevision =
      token.expectedRevision !== undefined && (consumed === undefined || token.expectedRevision > consumed)
        ? token.expectedRevision
        : undefined;
    const receipt = effectiveRevision !== undefined
      ? await workspace.run(command, { expectedRevision: effectiveRevision })
      : await workspace.run(command);
    if (isTokenCurrent(token)) {
      const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
      const currentConsumed = consumedRevisionRef.current;
      if (nextRev !== undefined) {
        if (currentConsumed === undefined || nextRev > currentConsumed) {
          if (currentConsumed !== undefined) consumedRevisionRef.current = undefined;
          const live = renderedRevisionRef.current;
          const effective = Math.max(nextRev, ackRevisionRef.current ?? 0, live ?? 0);
          ackRevisionRef.current = live === undefined || effective > live ? effective : undefined;
        }
      } else if (effectiveRevision !== undefined) {
        consumedRevisionRef.current = currentConsumed === undefined
          ? effectiveRevision
          : Math.max(currentConsumed, effectiveRevision);
        if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= consumedRevisionRef.current) {
          ackRevisionRef.current = undefined;
        }
      }
    }
    return receipt;
  };
  React.useEffect(() => {
    if (!workspace.state) return;
    setDraft(previous => {
      const values = readDraft(workspace.state?.settings);
      if (previous.scope === scope) for (const key of dirty.current) values[key] = previous.values[key];
      return { scope, values };
    });
  }, [workspace.state?.settings, scope]);

  const values = draft.scope === scope ? draft.values : readDraft(workspace.state?.settings);
  const blocked = !localMode || !workspace.state || workspace.loading || workspace.saving || !!workspace.pending || !!workspace.pendingCreate || busy;
  const edit = (key: DraftKey, value: string) => {
    const baseline = readDraft(workspace.state?.settings);
    if (draftRevisionRef.current === null) {
      draftRevisionRef.current = captureRevision();
    }
    if (value === baseline[key]) {
      dirty.current.delete(key);
    } else {
      dirty.current.add(key);
    }
    if (dirty.current.size === 0) {
      draftRevisionRef.current = null;
    }
    setIsDirty(dirty.current.size > 0);
    setDraft(previous => ({ scope, values: { ...(previous.scope === scope ? previous.values : baseline), [key]: value } }));
    setError(null);
  };
  const save = async () => {
    if (blocked || savingRef.current) return;
    const problem = validateLocalCompanyDraft(values);
    if (problem) { setError({ kind: 'validation' }); return; }
    const token = draftRevisionRef.current ?? captureRevision();
    const boundScope = token.scope;
    const normalized = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim()])) as DraftValues;
    normalized.defaultCurrency = normalized.defaultCurrency.toUpperCase();
    const companyProfile = Object.fromEntries((Object.keys(EMPTY_COMPANY) as Array<keyof LocalCompanyProfile>).map(key => [key, normalized[key]])) as LocalCompanyProfile;
    const previous = workspace.state?.settings.companyProfile;
    const bankChanged = (['bankName', 'bankAccount', 'swift'] as const).some(key => companyProfile[key] !== (previous?.[key] ?? ''));
    const payload: Partial<MistSettings> & { companyProfile: LocalCompanyProfile; bankChangeReason?: string } = {
      workspaceName: normalized.workspaceName, profileName: normalized.profileName,
      profileEmail: normalized.profileEmail, companyProfile,
      ...(bankChanged ? { bankChangeReason: '本机演示公司资料维护' } : {}),
    };
    savingRef.current = true; setBusy(true); setError(null);
    try {
      await runWithLock({ type: 'settings.update', payload }, token);
      if (!isTokenCurrent(token)) return;
      if (dirtyRef.current) { unsavedReleaseRef.current(); dirtyRef.current = false; }
      draftRevisionRef.current = null;
      dirty.current.clear(); setIsDirty(false); setDraft({ scope: boundScope, values: normalized });
      toast(uiText('本地公司资料已保存'));
    } catch (failure) {
      if (isTokenCurrent(token)) { unsavedRestoreRef.current(); setError(failure instanceof Error ? { kind: 'message', text: failure.message } : { kind: 'fallback', key: '本地资料保存失败' }); }
    } finally {
      if (isTokenCurrent(token)) { savingRef.current = false; setBusy(false); }
    }
  };
  const recover = async () => {
    if (recoveringRef.current || busy || workspace.saving) return;
    const boundScope = currentScope.current;
    const boundEpoch = scopeEpochRef.current;
    const seq = ++recoverSeq.current;
    recoveringRef.current = true;
    setError(null);
    try { await workspace.recover(); }
    catch (failure) { if (mounted.current && currentScope.current === boundScope && scopeEpochRef.current === boundEpoch && seq === recoverSeq.current) setError(failure instanceof Error ? { kind: 'message', text: failure.message } : { kind: 'fallback', key: '原请求核对失败' }); }
    finally { if (currentScope.current === boundScope && scopeEpochRef.current === boundEpoch && seq === recoverSeq.current) recoveringRef.current = false; }
  };

  const errorMessage = error ? error.kind === 'validation' ? validateLocalCompanyDraft(values) : error.kind === 'fallback' ? uiText(error.key) : error.text : '';

  if (!localMode) return <MistPage><PageHeader title={uiText("管理后台")} /><Card><EmptyState title={uiText("此资料页仅用于本机演示公司")} description={uiText("当前会话使用服务器账号，请打开对应的服务器管理设置。")} /></Card></MistPage>;

  const footer = <FormFooter><span className="mist-note">{uiText(busy || workspace.saving ? '正在保存本地资料…' : '保存后应用于本机演示公司')}</span><span className="mist-spacer" /><Button variant="primary" loading={busy} disabled={blocked} onClick={() => void save()}>{uiText("保存资料")}</Button></FormFooter>;
  if (embedded) return <>
    {errorMessage && <FailureNotice title={uiText("资料尚未保存")} detail={errorMessage} />}
    <Card>
      {!workspace.state ? <div className="mist-col" style={{ gap: 12, padding: '12px 0', maxWidth: 680 }} role="status" aria-busy="true" aria-label={uiText('正在读取本地空间')}><Skeleton height={18} width="36%" /><Skeleton height={12} /><Skeleton height={12} width="72%" /></div> : <>
        <FormSection title={uiText("本机身份")}>
          <FormGrid>
            <Field label={uiText("显示姓名")} required><TextInput aria-label={uiText("显示姓名")} maxLength={120} value={values.profileName} disabled={blocked} onChange={event => edit('profileName', event.target.value)} /></Field>
            <Field label={uiText("显示邮箱")}><TextInput aria-label={uiText("显示邮箱")} type="email" maxLength={240} value={values.profileEmail} disabled={blocked} onChange={event => edit('profileEmail', event.target.value)} /></Field>
            <Field label={uiText("当前设备时区")}><TextInput value={Intl.DateTimeFormat().resolvedOptions().timeZone} readOnly /></Field>
          </FormGrid>
        </FormSection>
        <FormSection title={uiText("本地开发模式")}>
          <KeyValue items={[{ label: '当前身份', value: session.user?.displayName || uiText('本地用户') }, { label: '本公司', value: workspace.workspace?.name || values.workspaceName }, { label: '数据位置', value: uiText('当前设备') }]} />
        </FormSection>
      </>}
      {footer}
    </Card>
    {session.hasRole?.('owner') && <Card><PlatformAiProvidersPanel sessionKey={session.sessionKey} /></Card>}
    {unsaved.dialog}
  </>;
  const fields = section === 'company' ? COMPANY_FIELDS : EXPORT_FIELDS;
  return <MistPage>
    <PageHeader eyebrow={uiText("管理与工具 · 本机演示公司")} title={uiText("管理后台")} actions={<Pill tone="neutral">{uiText("本地开发模式")}</Pill>} />
    {(errorMessage || workspace.error) && <FailureNotice title={uiText("资料尚未保存")} detail={errorMessage || workspace.error} retry={workspace.error && !busy ? () => void workspace.refresh() : undefined} retryLabel="重新读取" />}
    {workspace.pending && <Banner tone="warn" title={uiText("上一次保存结果待核对")} actions={<Button disabled={busy || workspace.saving} onClick={() => void recover()}>{uiText("核对原请求")}</Button>}>{uiText("输入已保留，核对完成后再继续保存。")}</Banner>}
    <div className="mist-wizard">
      <VerticalSteps mode="page" current={section} onSelect={selectSection} steps={[
        { id: 'company', label: '公司抬头', icon: Building2 },
        { id: 'export', label: '出口与收款', icon: Landmark },
        { id: 'workspace', label: '本公司', icon: FolderOpen },
        { id: 'local', label: '本地使用', icon: Laptop },
        ...(session.hasRole?.('owner') ? [{ id: 'ai', label: '平台 AI 模型', icon: Sparkles }] : []),
      ]} />
      <Card>
        {!workspace.state ? <div className="mist-col" style={{ gap: 12, padding: '12px 0', maxWidth: 680 }} role="status" aria-busy="true" aria-label={uiText('正在读取本地空间')}><Skeleton height={18} width="36%" /><Skeleton height={12} /><Skeleton height={12} width="72%" /></div> : <>
          {(section === 'company' || section === 'export') && <FormSection title={uiText(section === 'company' ? '公司抬头与联系方式' : '出口与收款资料')}>
            <FormGrid>{fields.map(field => <Field key={field.key} label={uiText(field.label)} hint={uiText(field.hint)} full={field.key === 'address' || field.key === 'englishAddress'}>
              <TextInput aria-label={uiText(field.label)} type={field.type ?? 'text'} maxLength={field.key.toLowerCase().includes('address') ? 500 : 240} value={values[field.key]} disabled={blocked} onChange={event => edit(field.key, event.target.value)} />
            </Field>)}</FormGrid>
          </FormSection>}
          {section === 'workspace' && <FormSection title={uiText("本公司")}>
            <FormGrid>
              <Field label={uiText("公司名称")} required><TextInput aria-label={uiText("公司名称")} maxLength={120} value={values.workspaceName} disabled={blocked} onChange={event => edit('workspaceName', event.target.value)} /></Field>
              <Field label={uiText("显示姓名")} required><TextInput aria-label={uiText("显示姓名")} maxLength={120} value={values.profileName} disabled={blocked} onChange={event => edit('profileName', event.target.value)} /></Field>
              <Field label={uiText("显示邮箱")}><TextInput aria-label={uiText("显示邮箱")} type="email" maxLength={240} value={values.profileEmail} disabled={blocked} onChange={event => edit('profileEmail', event.target.value)} /></Field>
              <Field label={uiText("当前设备时区")}><TextInput value={Intl.DateTimeFormat().resolvedOptions().timeZone} readOnly /></Field>
            </FormGrid>
          </FormSection>}
          {section === 'local' && <FormSection title={uiText("本地开发模式")}>
            <Banner variant="status" tone="neutral" title={uiText("资料保存在当前设备")}>{uiText("本地身份与公司资料独立于原服务器账号。业务记录保存到本机演示公司，切换设备不会自动带走这些资料。")}</Banner>
            <KeyValue items={[
              { label: '当前身份', value: session.user?.displayName || uiText('本地用户') },
              { label: '本公司', value: workspace.workspace?.name || values.workspaceName },
              { label: '公司抬头', value: values.legalName || values.englishName || uiText('尚未填写') },
              { label: '外部办理', value: uiText('报关、银行付款等外部事实仍按实际凭证登记。') },
            ]} />
          </FormSection>}
        </>}
        {section === 'ai' && <PageNavigationGuardContext.Provider value={registerAiChildGuard}><PlatformAiProvidersPanel sessionKey={session.sessionKey} /></PageNavigationGuardContext.Provider>}
        {section !== 'ai' && <FormFooter><span className="mist-note">{uiText(busy || workspace.saving ? '正在保存本地资料…' : '保存后应用于本机演示公司')}</span><span className="mist-spacer" /><Button variant="primary" loading={busy} disabled={blocked} onClick={() => void save()}>{uiText("保存资料")}</Button></FormFooter>}
      </Card>
    </div>
    {unsaved.dialog}
  </MistPage>;
}
