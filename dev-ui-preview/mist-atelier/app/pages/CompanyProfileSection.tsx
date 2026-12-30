import { uiText, ui } from '../../../../services/interfaceLanguage';
/** 公司资料：系统设置中的唯一维护入口，写入 settings.companyProfile；报价单、CI/PL 生成时读取当前值并冻结快照。 */
import React from 'react';
import { ArrowLeft, Copy, Save } from 'lucide-react';
import { FormFooter, Banner, Button, Field, FormGrid, FormSection, Mono, TextArea, TextInput, useToast } from '../../../../components/mist';
import { getAuthHeaders } from '../../../../services/authHeaders';
import { getAuthApiBase } from '../../../../services/authService';
import type { MistCompanyProfile } from '../../../../server/src/shared/mistWorkspace';
import { useMistSession } from '../runtime/auth';
import { requestMistAuthRecheck } from '../runtime/authRecheck';
import { useMistWorkspace } from '../runtime/workspace';
import { useNav } from '../nav';
import { View } from '../../../../types';
import { OptionInput } from './OptionInput';
import { CURRENCIES } from '../runtime/tradeOptions';
import { FailureNotice } from '../runtime/FailureNotice';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { maxValidRevision } from './modules/useRevisionLock';

/** 公司代码：同事在登录页「立即注册 › 加入公司」时填写；读不到（如本地模式）时不显示。 */
function CompanyJoinCode() {
  const session = useMistSession(), toast = useToast();
  const [code, setCode] = React.useState<string | null>(null);
  React.useEffect(() => {
    setCode(null);
    if (session.localMode) return;
    let live = true;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 15_000);
    void fetch(`${getAuthApiBase()}/auth/companies`, { headers: getAuthHeaders(), credentials: 'include', signal: controller.signal })
      .then(res => {
        if (res.status === 401 && live && !controller.signal.aborted) requestMistAuthRecheck();
        return res.ok ? res.json() : null;
      })
      .then(body => { if (!live || !body) return; const current = (body.companies ?? []).find((c: { id: string }) => c.id === body.currentCompanyId); setCode(typeof current?.slug === 'string' ? current.slug : null); })
      .catch(() => {})
      .finally(() => { window.clearTimeout(timer); });
    return () => { live = false; window.clearTimeout(timer); controller.abort(); };
  }, [session.localMode, session.sessionKey]);
  if (!code) return null;
  const copy = async () => { try { await navigator.clipboard.writeText(code); toast('公司代码已复制'); } catch { toast('请手动复制公司代码'); } };
  return <FormSection title={uiText("同事注册")}>
    <div className="mist-row"><span className="mist-note">{uiText("公司代码")}</span><Mono>{code}</Mono><Button size="sm" variant="quiet" icon={Copy} onClick={() => void copy()}>{uiText("复制")}</Button></div>
  </FormSection>;
}

export type CompanyProfileKey = keyof MistCompanyProfile;
export type CompanyProfileField = { key: CompanyProfileKey; label: string; type?: React.HTMLInputTypeAttribute; hint?: string };
export const COMPANY_FIELDS: CompanyProfileField[] = [
  { key: 'legalName', label: '公司中文抬头' },
  { key: 'englishName', label: '公司英文抬头' },
  { key: 'address', label: '中文联系地址' },
  { key: 'englishAddress', label: '英文联系地址' },
  { key: 'registeredAddress', label: '中文注册地址' },
  { key: 'registeredEnglishAddress', label: '英文注册地址' },
  { key: 'phone', label: '联系电话', type: 'tel' },
  { key: 'email', label: '公司联系邮箱', type: 'email' },
];
export const EXPORT_FIELDS: CompanyProfileField[] = [
  { key: 'taxId', label: '税务登记编号' },
  { key: 'customsCode', label: '海关登记编码' },
  { key: 'bankName', label: '收款银行名称' },
  { key: 'bankAddress', label: '银行地址' },
  { key: 'bankAccount', label: '收款账号' },
  { key: 'swift', label: 'SWIFT / BIC' },
  { key: 'defaultCurrency', label: '常用结算币种' },
];
export const EMPTY_COMPANY: Required<MistCompanyProfile> = {
  legalName: '', englishName: '', address: '', englishAddress: '', registeredAddress: '', registeredEnglishAddress: '', phone: '', email: '',
  taxId: '', customsCode: '', bankName: '', bankAddress: '', bankAccount: '', swift: '', defaultCurrency: '',
};
export const BANK_PROFILE_KEYS: readonly CompanyProfileKey[] = ['bankName', 'bankAddress', 'bankAccount', 'swift'];
const KEYS = Object.keys(EMPTY_COMPANY) as CompanyProfileKey[];
const label = (key: CompanyProfileKey) => [...COMPANY_FIELDS, ...EXPORT_FIELDS].find(field => field.key === key)!.label;
export const readCompanyProfile = (profile?: Partial<MistCompanyProfile>): Required<MistCompanyProfile> => ({ ...EMPTY_COMPANY, ...profile });

/** 返回可直接展示的错误，并指出字段；服务端用同一规则兜底。 */
export function validateCompanyProfile(values: MistCompanyProfile): { key?: CompanyProfileKey; message: string } | null {
  if (KEYS.some(key => (values[key]??'').trim()) && !values.legalName.trim() && !values.englishName.trim()) return { key: 'legalName', message: '请填写中文或英文公司抬头' };
  for (const key of KEYS) { const limit = key.toLowerCase().includes('address') ? 500 : 240; if ((values[key]??'').length > limit) return { key, message: `${label(key)}不能超过${limit}字` }; }
  if (values.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email.trim())) return { key: 'email', message: '公司联系邮箱格式不正确，请填写如 name@example.com 的完整地址' };
  if (values.defaultCurrency.trim() && !/^[A-Z]{3}$/.test(values.defaultCurrency.trim().toUpperCase())) return { key: 'defaultCurrency', message: '常用结算币种须为三位英文字母，如 USD、CNY、EUR' };
  return null;
}

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
const normalizeFieldValue = (key: CompanyProfileKey, raw: string): string =>
  key === 'defaultCurrency' ? raw.trim().toUpperCase() : raw.trim();

export function CompanyProfileSection({ member, active = true }: { member: boolean; active?: boolean }) {
  const workspace = useMistWorkspace(), session = useMistSession(), toast = useToast(), nav = useNav();
  const scope = `${session.sessionKey}:${workspace.workspace?.id ?? ''}`, activeScope = React.useRef(scope); activeScope.current = scope;
  const stored = workspace.state?.settings.companyProfile;
  const storedRef = React.useRef(stored);
  storedRef.current = stored;
  const renderedRevision = validRevision(workspace.workspace?.revision);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  renderedRevisionRef.current = renderedRevision;
  const expectedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const prevRenderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const prevScopeRef = React.useRef(scope);
  const opEpochRef = React.useRef(0);
  const syncToRenderedRevision = (rev: number | undefined) => {
    prevRenderedRevisionRef.current = rev;
    if (ackRevisionRef.current !== undefined) {
      if (rev === undefined || rev < ackRevisionRef.current) {
        expectedRevisionRef.current = ackRevisionRef.current;
        return;
      }
      ackRevisionRef.current = undefined;
    }
    if (rev !== undefined && consumedRevisionRef.current === rev) {
      expectedRevisionRef.current = undefined;
    } else {
      consumedRevisionRef.current = undefined;
      expectedRevisionRef.current = rev;
    }
  };
  const host = React.useRef<HTMLDivElement>(null), dirty = React.useRef(new Set<CompanyProfileKey>()), working = React.useRef(false), mounted = React.useRef(false);
  const [draft, setDraft] = React.useState(() => ({ scope, values: readCompanyProfile(stored) }));
  const [bankChangeReason, setBankChangeReason] = React.useState('');
  const [problem, setProblem] = React.useState<{ key?: CompanyProfileKey | 'bankChangeReason'; message: string } | null>(null), [busy, setBusy] = React.useState(false), [saved, setSaved] = React.useState(false);
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // 切换账号或公司：丢弃草稿与错误，绝不把上一家公司的资料带入。
  React.useEffect(() => {
    if (prevScopeRef.current !== scope) {
      prevScopeRef.current = scope;
      opEpochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      prevRenderedRevisionRef.current = renderedRevisionRef.current;
      expectedRevisionRef.current = renderedRevisionRef.current;
    }
    dirty.current.clear(); working.current = false; setBusy(false); setProblem(null); setSaved(false); setBankChangeReason(''); setDraft({ scope, values: readCompanyProfile(workspace.state?.settings.companyProfile) });
  }, [scope]);
  // 读回服务端最新值；只保留本公司内正在编辑的字段。
  // 尚未编辑（clean）时同步更新 expectedRevision，避免后续保存产生假冲突；一旦开始编辑（dirty）则锁定版本。
  React.useEffect(() => {
    if (renderedRevision !== prevRenderedRevisionRef.current) {
      prevRenderedRevisionRef.current = renderedRevision;
      if (dirty.current.size === 0) syncToRenderedRevision(renderedRevision);
    }
    setDraft(previous => { const values = readCompanyProfile(stored); if (previous.scope === scope) for (const key of dirty.current) values[key] = previous.values[key]; return { scope, values }; });
  }, [stored, scope, renderedRevision]);
  const values = draft.scope === scope ? draft.values : readCompanyProfile(stored);
  const baseline = React.useMemo(() => readCompanyProfile(stored), [stored]);
  const locked = member || !workspace.state || workspace.loading || workspace.saving || !!workspace.pending || !!workspace.pendingCreate || busy;
  const empty = !KEYS.some(key => stored?.[key]?.trim());
  const bankChanged = BANK_PROFILE_KEYS.some(key => values[key].trim() !== (stored?.[key] ?? ''));
  const currentSnapshot = React.useMemo(
    () => JSON.stringify({
      values: Object.fromEntries(KEYS.map(key => [key, dirty.current.has(key) ? values[key] : baseline[key]])),
      bankChangeReason: bankChanged ? bankChangeReason : '',
    }),
    [values, baseline, bankChanged, bankChangeReason],
  );
  const initialSnapshot = React.useMemo(
    () => JSON.stringify({
      values: Object.fromEntries(KEYS.map(key => [key, baseline[key]])),
      bankChangeReason: '',
    }),
    [baseline],
  );
  const hasUnsavedChanges = !member && !!workspace.state && !workspace.pending && !workspace.pendingCreate && currentSnapshot !== initialSnapshot;
  const unsaved = useUnsavedGuard({ dirty: hasUnsavedChanges });
  const returnId = nav?.route?.section === 'company' && nav.route.id ? nav.route.id : undefined;
  const edit = (key: CompanyProfileKey, value: string) => {
    if (normalizeFieldValue(key, value) === normalizeFieldValue(key, baseline[key])) {
      dirty.current.delete(key);
      if (dirty.current.size === 0) syncToRenderedRevision(renderedRevisionRef.current);
    } else {
      if (dirty.current.size === 0 && (
        (expectedRevisionRef.current === undefined && (renderedRevision === undefined || renderedRevision !== consumedRevisionRef.current))
        || renderedRevision !== prevRenderedRevisionRef.current
      )) {
        syncToRenderedRevision(renderedRevision);
      }
      dirty.current.add(key);
    }
    setSaved(false); setProblem(current => current?.key === key || !current?.key ? null : current); setDraft(previous => ({ scope, values: { ...(previous.scope === scope ? previous.values : readCompanyProfile(stored)), [key]: value } }));
  };
  const reload = async () => {
    if (locked || working.current) return;
    const bound = activeScope.current, token = ++opEpochRef.current;
    working.current = true;
    setBusy(true);
    dirty.current.clear();
    ackRevisionRef.current = undefined;
    consumedRevisionRef.current = undefined;
    syncToRenderedRevision(renderedRevisionRef.current);
    setProblem(null);
    setSaved(false);
    setBankChangeReason('');
    setDraft({ scope: bound, values: readCompanyProfile(storedRef.current) });
    try {
      await workspace.refresh();
      if (mounted.current && activeScope.current === bound && opEpochRef.current === token && dirty.current.size === 0) {
        ackRevisionRef.current = undefined;
        consumedRevisionRef.current = undefined;
        syncToRenderedRevision(renderedRevisionRef.current);
        setDraft({ scope: bound, values: readCompanyProfile(storedRef.current) });
      }
    } catch (failure) {
      if (mounted.current && activeScope.current === bound && opEpochRef.current === token) {
        const message = failure instanceof Error ? failure.message : '公司资料读取失败';
        setProblem({ message });
        toast(message, 'bad');
      }
    } finally {
      if (opEpochRef.current === token) {
        working.current = false;
        if (mounted.current && activeScope.current === bound) setBusy(false);
      }
    }
  };
  const save = async () => {
    if (locked || working.current) return;
    const normalized = Object.fromEntries(KEYS.map(key => [key, values[key].trim()])) as Required<MistCompanyProfile>; normalized.defaultCurrency = normalized.defaultCurrency.toUpperCase();
    const focusProfileField = (key: string) => {
      const node = host.current?.querySelector<HTMLElement>(`[data-profile-field="${key}"]`);
      const target = node && (node.matches('input,textarea,select') ? node : node.querySelector<HTMLElement>('input,textarea,select'));
      if (target) { target.focus(); target.scrollIntoView?.({ block: 'center' }); }
    };
    const invalid = validateCompanyProfile(normalized);
    if (invalid) { setProblem(invalid); if (invalid.key) focusProfileField(invalid.key); return; }
    const changed = KEYS.filter(key => dirty.current.has(key) && normalized[key] !== (stored?.[key] ?? ''));
    if (!changed.length) {
      dirty.current.clear();
      syncToRenderedRevision(renderedRevisionRef.current);
      setDraft({ scope, values: readCompanyProfile(stored) });
      toast('公司资料没有改动');
      return;
    }
    const bankModified = BANK_PROFILE_KEYS.some(key => changed.includes(key));
    const trimmedReason = bankChangeReason.trim();
    if (bankModified && !trimmedReason) {
      setProblem({ key: 'bankChangeReason', message: '修改银行信息须填写变更原因' });
      focusProfileField('bankChangeReason');
      return;
    }
    if (bankModified && trimmedReason.length > 500) {
      setProblem({ key: 'bankChangeReason', message: '银行信息变更原因不能超过500字' });
      return;
    }
    // 只提交改动的字段；服务端按字段合并，未提交的字段保持原值。
    const companyProfile = Object.fromEntries(changed.map(key => [key, normalized[key]])) as Partial<MistCompanyProfile>;
    const fallbackRevision = renderedRevision !== consumedRevisionRef.current ? renderedRevision : undefined;
    const expectedRevision = validRevision(expectedRevisionRef.current ?? fallbackRevision);
    if (expectedRevisionRef.current === undefined && expectedRevision !== undefined) expectedRevisionRef.current = expectedRevision;
    const command = { type: 'settings.update' as const, payload: { companyProfile, ...(bankModified ? { bankChangeReason: trimmedReason } : {}) } };
    const bound = activeScope.current, token = ++opEpochRef.current; working.current = true; setBusy(true); setProblem(null);
    unsaved.release();
    try {
      const receipt = expectedRevision === undefined
        ? await workspace.run(command)
        : await workspace.run(command, { expectedRevision });
      if (!mounted.current || activeScope.current !== bound || opEpochRef.current !== token) return;
      const nextRevision = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
      if (nextRevision !== undefined) {
        const live = renderedRevisionRef.current;
        const effective = live !== undefined && live > nextRevision ? live : nextRevision;
        consumedRevisionRef.current = undefined;
        expectedRevisionRef.current = effective;
        prevRenderedRevisionRef.current = live;
        ackRevisionRef.current = live === undefined || effective > live ? effective : undefined;
      } else {
        ackRevisionRef.current = undefined;
        consumedRevisionRef.current = expectedRevision;
        expectedRevisionRef.current = undefined;
      }
      dirty.current.clear();
      setDraft({ scope: bound, values: normalized });
      setBankChangeReason('');
      setSaved(true); toast('公司资料已保存');
    } catch (failure) {
      // 保存失败保留草稿（dirty 不清），恢复未保存守卫，用户可修正后重试。
      if (mounted.current && activeScope.current === bound && opEpochRef.current === token) {
        const errObj = failure as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
        if (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') {
          ackRevisionRef.current = undefined;
          consumedRevisionRef.current = undefined;
          const liveNow = maxValidRevision(workspace.getLiveRevision?.(), renderedRevisionRef.current);
          if (liveNow !== undefined) {
            renderedRevisionRef.current = liveNow;
            expectedRevisionRef.current = liveNow;
          }
        }
        unsaved.restore();
        const message = failure instanceof Error ? failure.message : '公司资料保存失败';
        setProblem({ message });
        toast(message, 'bad');
      }
    } finally { if (mounted.current && activeScope.current === bound && opEpochRef.current === token) { working.current = false; setBusy(false); } }
  };
  const fieldGuideKeys: Partial<Record<CompanyProfileKey, string>> = {
    legalName: 'company-profile.legal-name',
    englishName: 'company-profile.english-name',
    bankName: 'company-profile.bank',
  };
  const field = (f: CompanyProfileField) => {
    const guideKey = fieldGuideKeys[f.key];
    return <Field key={f.key} label={uiText(f.label)} hint={uiText(problem?.key === f.key ? undefined : f.hint)} error={problem?.key === f.key ? problem.message : undefined}>
      {f.key === 'defaultCurrency'
        ? <div data-profile-field={f.key}><OptionInput ariaLabel={f.label} strict options={CURRENCIES} value={values[f.key]} disabled={locked} onChange={value => edit(f.key, value)} /></div>
        : <TextInput data-profile-field={f.key} data-ai-sensitive={f.key === 'taxId' || f.key === 'bankAccount' || f.key === 'swift' ? 'true' : undefined} aria-label={uiText(f.label)} type={f.type} value={values[f.key]} disabled={locked} data-ai-guide={guideKey} data-ai-guide-label={guideKey ? uiText(f.label) : undefined} className={f.key === 'swift' || f.key === 'bankAccount' ? 'mist-mono' : undefined} onChange={event => edit(f.key, event.target.value)} />}
    </Field>;
  };
  const notices = empty || !stored?.legalName?.trim() || (problem && !problem.key);
  return <div data-company-profile ref={host}>
    <CompanyJoinCode />
    <FormSection title={uiText("公司资料与单据抬头")} description={uiText("作用于报价单、采购合同、CI/PL 等对外单据")}>
      {notices && <div className="mist-col" style={{ gap: 12, marginBottom: 16 }}>
      {member && empty && <Banner tone="neutral" title={uiText("公司资料待补全")}>{uiText("请联系管理员")}</Banner>}
      {!member && empty && <Banner tone="neutral" title={uiText("尚未填写公司资料")}>{uiText("报价单、采购合同、CI/PL 等对外单据依赖此处抬头。")}</Banner>}
      {!member && !empty && !stored?.legalName?.trim() && <Banner tone="warn" title={uiText("缺少公司中文抬头")}>{uiText("报价单与合同需要中文抬头，补全后才能生成。")}</Banner>}
      {problem && !problem.key && <FailureNotice title="公司资料未保存" detail={problem.message} retry={locked ? undefined : () => void reload()} retryLabel="重新读取" />}
      </div>}
      <FormGrid>{COMPANY_FIELDS.map(field)}</FormGrid>
    </FormSection>
    <FormSection title={uiText("出口与收款")}>
      <FormGrid>{EXPORT_FIELDS.map(field)}</FormGrid>
      {bankChanged && !member && <div style={{ marginTop: 12 }}>
        <Field label={uiText("银行信息变更原因")} required error={problem?.key === 'bankChangeReason' ? problem.message : undefined}>
          <TextArea
            data-profile-field="bankChangeReason"
            aria-label={uiText("银行信息变更原因")}
            rows={2}
            maxLength={500}
            value={bankChangeReason}
            disabled={locked}
            onChange={event => {
              setBankChangeReason(event.target.value);
              setProblem(current => current?.key === 'bankChangeReason' || !current?.key ? null : current);
            }}
          />
        </Field>
      </div>}
    </FormSection>
    {active && <FormFooter>
      <span className="mist-note">{uiText(busy ? '正在保存…' : saved ? '已保存' : member ? '只读' : '')}</span><span className="mist-spacer" />
      {returnId && session.canAccessView?.(View.Quotations) !== false && <Button icon={ArrowLeft} disabled={busy} onClick={() => unsaved.guard(() => nav?.go('quotations', returnId))}>{uiText("返回报价")}</Button>}
      {!member && <Button variant="primary" icon={Save} disabled={locked} loading={busy} data-ai-guide="company-profile.save" data-ai-guide-label={uiText("保存公司资料")} onClick={() => void save()}>{uiText("保存公司资料")}</Button>}
    </FormFooter>}
    {unsaved.dialog}
  </div>;
}
