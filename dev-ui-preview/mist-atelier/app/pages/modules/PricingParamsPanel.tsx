import { isEnglishCatalogueLoaded, uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import {businessNow} from '../../runtime/businessClock';
/** 定价参数版本：按板块设置标准成本加成率与佣金率（带版本与生效日），仅管理层可改；定价试算保存时冻结适用版本。 */
import React from 'react';
import { Banner, Button, Card, CardHeader, DataTable, Field, FormGrid, Mono, Select, TextArea, TextInput, useToast, type Column } from '../../../../../components/mist';
import { platformBusinessDate } from '../../../../../server/src/shared/mistPlatform';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { PRICING_PARAM_FAMILY_LABEL, PRICING_PARAM_MAX, applicablePricingParams, normalizePricingPercent, upcomingPricingParams, type PricingParamFamily, type PricingParamVersion } from '../../../../../server/src/shared/mistPricingParams';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { businessWhen } from './pageKit';
import { FailureNotice } from '../../runtime/FailureNotice';
import { isRevisionConflictError } from './useRevisionLock';
import { useUnsavedGuard } from './useUnsavedGuard';

const FAMILIES: PricingParamFamily[] = ['garment', 'fabric'];
export function pricingParamsDraftProblem(input: { profitMargin: string; commissionRate: string; effectiveFrom: string; reason: string }, today: string) {
  if (normalizePricingPercent(input.profitMargin, PRICING_PARAM_MAX.profitMargin) === null) return `标准成本加成率须为 0–${PRICING_PARAM_MAX.profitMargin} 之间的数字，最多两位小数`;
  if (normalizePricingPercent(input.commissionRate, PRICING_PARAM_MAX.commissionRate) === null) return `标准佣金率须为 0–${PRICING_PARAM_MAX.commissionRate} 之间的数字，最多两位小数`;
  const effectiveFrom = input.effectiveFrom.trim();
  if (!isCalendarDay(effectiveFrom)) return '请选择生效日';
  if (effectiveFrom < today) return '生效日不能早于今天；参数不追溯已保存的定价记录';
  if (!input.reason.trim()) return '请填写调整原因';
  return '';
}
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
type PricingParamsInput = { family: PricingParamFamily; profitMargin: string; commissionRate: string; effectiveFrom: string; reason: string };
const emptyPricingParamsInput = (today: string): PricingParamsInput => ({ family: 'garment', profitMargin: '', commissionRate: '0', effectiveFrom: today, reason: '' });
const samePricingParamsInput = (a: PricingParamsInput, b: PricingParamsInput) =>
  a.family === b.family && a.profitMargin === b.profitMargin && a.commissionRate === b.commissionRate && a.effectiveFrom === b.effectiveFrom && a.reason === b.reason;

export function PricingParamsPanel() {
  const w = useMistWorkspace(), session = useMistSession(), toast = useToast();
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const rows: PricingParamVersion[] = w.state?.platform.pricingParams || [];
  const today = platformBusinessDate(businessNow());
  const canAdmin = session.hasPermission('pricing:admin') && !Array.isArray(w.workspace?.access?.manageableCustomerIds);
  const canReadProfit = session.hasPermission('sensitive:profit');
  const canAdminRef = React.useRef(canAdmin);
  canAdminRef.current = canAdmin;
  const [input, setInput] = React.useState<PricingParamsInput>(() => emptyPricingParamsInput(today));
  const [baseline, setBaseline] = React.useState<PricingParamsInput>(() => emptyPricingParamsInput(today));
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
  const workspaceKey = `${session.sessionKey || session.user?.id || ''}\0${w.workspace?.id ?? ''}`;
  const renderedRevision = validRevision(w.workspace?.revision);
  const dirty = canAdmin && !w.pending && !w.pendingCreate && !samePricingParamsInput(input, baseline);
  const unsaved = useUnsavedGuard({ dirty });
  const activeKeyRef = React.useRef(workspaceKey);
  const prevKeyRef = React.useRef(workspaceKey);
  const scopeEpochRef = React.useRef(0);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const lockedRevisionRef = React.useRef<number | undefined>(undefined);
  const wasDirtyRef = React.useRef(false);
  const dirtyRef = React.useRef(dirty);
  const unsavedReleaseRef = React.useRef(unsaved.release);
  const unsavedRestoreRef = React.useRef(unsaved.restore);
  const mountedRef = React.useRef(true);
  const lockRef = React.useRef<symbol | null>(null);
  const opEpochRef = React.useRef(0);
  const wRef = React.useRef(w);
  wRef.current = w;

  const readLiveRevision = (): number | undefined => {
    const g = validRevision(wRef.current.getLiveRevision?.());
    const p = renderedRevisionRef.current;
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };

  const resolveRevision = (liveInput: number | undefined): number | undefined => {
    const live = validRevision(liveInput);
    const consumed = consumedRevisionRef.current;
    const activeConsumed = consumed !== undefined && live !== undefined && live > consumed ? undefined : consumed;
    const ack = ackRevisionRef.current;
    const candidate = live !== undefined && ack !== undefined ? Math.max(live, ack) : (ack ?? live);
    if (activeConsumed !== undefined && candidate !== undefined && candidate <= activeConsumed) return undefined;
    return candidate;
  };

  React.useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  React.useLayoutEffect(() => {
    unsavedReleaseRef.current = unsaved.release;
    unsavedRestoreRef.current = unsaved.restore;
    if (prevKeyRef.current !== workspaceKey) {
      if (dirty) unsavedReleaseRef.current();
      dirtyRef.current = false;
      prevKeyRef.current = workspaceKey;
      activeKeyRef.current = workspaceKey;
      scopeEpochRef.current += 1;
      opEpochRef.current += 1;
      lockRef.current = null;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      renderedRevisionRef.current = renderedRevision;
      lockedRevisionRef.current = undefined;
      wasDirtyRef.current = false;
      const fresh = emptyPricingParamsInput(platformBusinessDate(businessNow()));
      setBusy(false);
      setError('');
      setInput(fresh);
      setBaseline(fresh);
      return;
    }
    dirtyRef.current = dirty;
    renderedRevisionRef.current = renderedRevision;
    if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
    if (dirty && !wasDirtyRef.current) {
      const liveNow = validRevision(wRef.current.getLiveRevision?.());
      const base = liveNow !== undefined && renderedRevision !== undefined ? Math.max(liveNow, renderedRevision) : (liveNow ?? renderedRevision);
      lockedRevisionRef.current = resolveRevision(base);
    } else if (!dirty && wasDirtyRef.current) {
      lockedRevisionRef.current = undefined;
    }
    wasDirtyRef.current = dirty;
  }, [workspaceKey, renderedRevision, dirty, unsaved.release, unsaved.restore]);

  React.useEffect(() => {
    if (canAdmin || busy || w.saving || lockRef.current) return;
    unsavedReleaseRef.current();
    dirtyRef.current = false;
    wasDirtyRef.current = false;
    lockedRevisionRef.current = undefined;
    const fresh = emptyPricingParamsInput(platformBusinessDate(businessNow()));
    setError('');
    setInput(fresh);
    setBaseline(fresh);
  }, [canAdmin, busy, w.saving]);

  const recordReceipt = (sentRevision: number | undefined, receipt: unknown, boundKey: string, boundScopeEpoch: number) => {
    if (!mountedRef.current || activeKeyRef.current !== boundKey || scopeEpochRef.current !== boundScopeEpoch) return;
    const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
    if (nextRev !== undefined) {
      const consumed = consumedRevisionRef.current;
      if (consumed !== undefined) {
        if (nextRev > consumed) {
          consumedRevisionRef.current = undefined;
        } else {
          return;
        }
      }
      const prevAck = ackRevisionRef.current;
      ackRevisionRef.current = prevAck !== undefined && prevAck > nextRev ? prevAck : nextRev;
    } else if (sentRevision !== undefined) {
      const nextConsumed = consumedRevisionRef.current !== undefined ? Math.max(consumedRevisionRef.current, sentRevision) : sentRevision;
      consumedRevisionRef.current = nextConsumed;
      if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= nextConsumed) {
        ackRevisionRef.current = undefined;
      }
    }
  };

  const problem = pricingParamsDraftProblem(input, today);
  const locked = busy || w.saving || !!w.pending || !!w.pendingCreate;
  const blocked = !canAdmin ? '仅管理层（定价管理权限）可修改标准参数' : locked ? '正在保存，请稍候' : problem;
  const reasonText = React.useMemo(
    () => uiText(blocked || '保存后，生效日起的新定价试算按此版本比对'),
    [blocked, locale, englishReady],
  );
  const save = async () => {
    if (!canAdminRef.current || blocked || lockRef.current) return;
    const token = Symbol('pricing-params-save');
    const bound = workspaceKey;
    const boundScopeEpoch = scopeEpochRef.current;
    const opEpoch = ++opEpochRef.current;
    const submitted = input;
    const expectedRevision = dirtyRef.current ? lockedRevisionRef.current : resolveRevision(readLiveRevision());
    lockRef.current = token;
    setBusy(true);
    setError('');
    try {
      const command = { type: 'platform.pricingParams.set' as const, payload: { family: submitted.family, profitMargin: submitted.profitMargin.trim(), commissionRate: submitted.commissionRate.trim(), effectiveFrom: submitted.effectiveFrom.trim(), reason: submitted.reason.trim() } };
      const receipt = expectedRevision !== undefined
        ? await w.run(command, { expectedRevision })
        : await w.run(command);
      recordReceipt(expectedRevision, receipt, bound, boundScopeEpoch);
      if (!mountedRef.current || activeKeyRef.current !== bound || scopeEpochRef.current !== boundScopeEpoch || opEpochRef.current !== opEpoch) return;
      if (dirtyRef.current) { unsavedReleaseRef.current(); dirtyRef.current = false; }
      const nextInput = { ...submitted, profitMargin: '', reason: '' };
      lockedRevisionRef.current = undefined;
      wasDirtyRef.current = false;
      toast(ui`已新增${uiText(PRICING_PARAM_FAMILY_LABEL[submitted.family])}标准参数版本；已保存的定价记录不变`);
      setInput(nextInput);
      setBaseline(nextInput);
    } catch (e) {
      if (!mountedRef.current || activeKeyRef.current !== bound || scopeEpochRef.current !== boundScopeEpoch || opEpochRef.current !== opEpoch) return;
      if (isRevisionConflictError(e)) {
        consumedRevisionRef.current = undefined;
        const refreshed = resolveRevision(readLiveRevision());
        if (refreshed !== undefined) lockedRevisionRef.current = refreshed;
      }
      unsavedRestoreRef.current();
      setError(e instanceof Error ? e.message : '未能保存标准参数');
    } finally {
      if (lockRef.current === token) {
        lockRef.current = null;
        if (mountedRef.current && activeKeyRef.current === bound && scopeEpochRef.current === boundScopeEpoch && opEpochRef.current === opEpoch) setBusy(false);
      }
    }
  };
  const hasMargin = (r: Pick<PricingParamVersion, 'profitMargin' | 'profitMasked'>) =>
    canReadProfit && !r.profitMasked && r.profitMargin !== undefined && r.profitMargin !== null && String(r.profitMargin).trim() !== '';
  const cols: Column<PricingParamVersion>[] = React.useMemo(() => [
    { key: 'family', header: '板块', width: '80px', render: r => uiText(PRICING_PARAM_FAMILY_LABEL[r.family]) },
    { key: 'version', header: '版本', width: '64px', render: r => <Mono>V{r.version}</Mono> },
    { key: 'markup', header: '成本加成率', width: '100px', align: 'right', render: r => <span className="mist-num">{hasMargin(r) ? `${r.profitMargin}%` : uiText('已隐藏')}</span> },
    { key: 'commission', header: '佣金率', width: '90px', align: 'right', render: r => <span className="mist-num">{r.commissionRate}%</span> },
    { key: 'from', header: '生效日', width: '110px', render: r => r.effectiveFrom },
    { key: 'reason', header: '调整原因', hideOnMobile: true, render: r => <span>{(!canReadProfit || r.profitMasked) ? uiText('已隐藏') : (r.reason || '—')}</span> },
    { key: 'by', header: '设置人 / 时间', hideOnMobile: true, render: r => <span>{`${r.createdBy || '—'} · ${businessWhen(r.createdAt)}`}</span> },
  ], [locale, englishReady, canReadProfit]);
  return <div className="mist-col" data-pricing-params>
    <Banner title={uiText("标准参数")}>{uiText("按板块设定标准成本加成率与佣金率。定价试算保存时按订单类型冻结当天适用的版本；加成率低于标准须写偏离理由。汇率、退税率与采购成本是单笔事实，每次试算按依据填写。")}</Banner>
    <section className="mist-grid">{FAMILIES.map(f => { const cur = applicablePricingParams(rows, f, today), next = upcomingPricingParams(rows, f, today);
      return <Card key={f} className="mist-col-6"><CardHeader title={ui`${uiText(PRICING_PARAM_FAMILY_LABEL[f])} · 当前适用`} sub={uiText(cur ? `V${cur.version}，${cur.effectiveFrom} 起生效` : '尚未设置：试算不做标准比对')} /><div className="mist-card-body"><span className="mist-h2 mist-num" data-params-current={f}>{cur ? (hasMargin(cur) ? uiText(`加成 ${cur.profitMargin}% · 佣金 ${cur.commissionRate}%`) : (locale === 'en-US' ? `Commission ${cur.commissionRate}%` : `佣金 ${cur.commissionRate}%`)) : uiText('未设置')}</span>{next && <p className="mist-sub">{hasMargin(next) ? ui`待生效：V${next.version} 加成 ${next.profitMargin}% · 佣金 ${next.commissionRate}%（${next.effectiveFrom} 起）` : (locale === 'en-US' ? `Upcoming: V${next.version} · Commission ${next.commissionRate}% (from ${next.effectiveFrom})` : `待生效：V${next.version} 佣金 ${next.commissionRate}%（${next.effectiveFrom} 起）`)}</p>}</div></Card>; })}</section>
    <Card><CardHeader title={uiText("新增参数版本")} /><div className="mist-card-body mist-col">
      {!canAdmin && <Banner variant="status" tone="warn" title={uiText("只读")}>{uiText("仅管理层（定价管理权限）可修改标准参数；你可以查看当前参数与版本记录。")}</Banner>}
      {error && <FailureNotice title={uiText("未能保存")} detail={uiText(error)} />}
      <FormGrid>
        <Field label={uiText("板块")} required><Select aria-label={uiText("参数板块")} value={input.family} disabled={!canAdmin || locked} options={FAMILIES.map(f => ({ value: f, label: PRICING_PARAM_FAMILY_LABEL[f] }))} onChange={e => setInput({ ...input, family: e.target.value as PricingParamFamily })} /></Field>
        <Field label={uiText("标准成本加成率（%）")} required hint={ui`0–${PRICING_PARAM_MAX.profitMargin}，最多两位小数`}><TextInput aria-label={uiText("标准成本加成率")} inputMode="decimal" value={input.profitMargin} disabled={!canAdmin || locked} onChange={e => setInput({ ...input, profitMargin: e.target.value })} /></Field>
        <Field label={uiText("标准佣金率（%）")} required hint={ui`0–${PRICING_PARAM_MAX.commissionRate}；无代理填 0`}><TextInput aria-label={uiText("标准佣金率")} inputMode="decimal" value={input.commissionRate} disabled={!canAdmin || locked} onChange={e => setInput({ ...input, commissionRate: e.target.value })} /></Field>
        <Field label={uiText("生效日")} required hint={uiText("不能早于今天，不追溯")}><TextInput aria-label={uiText("参数生效日")} type="date" min={today} value={input.effectiveFrom} disabled={!canAdmin || locked} onChange={e => setInput({ ...input, effectiveFrom: e.target.value })} /></Field>
        <Field label={uiText("调整原因")} required full><TextArea aria-label={uiText("参数调整原因")} value={input.reason} disabled={!canAdmin || locked} onChange={e => setInput({ ...input, reason: e.target.value })} /></Field>
      </FormGrid>
      <div className="mist-row"><span className="mist-note" data-params-reason>{reasonText}</span><span className="mist-spacer" /><Button variant="primary" loading={busy} disabled={!!blocked} title={uiText(blocked || undefined)} onClick={() => void save()}>{uiText("保存参数版本")}</Button></div>
    </div></Card>
    <Card><CardHeader title={uiText("版本记录")} sub={ui`${rows.length} 个版本`} /><DataTable ariaLabel={uiText("定价参数版本记录")} rowKey={r => r.id} rows={[...rows].sort((a, b) => a.family.localeCompare(b.family) || b.version - a.version)} columns={cols} empty={uiText("尚未设置标准参数")} /></Card>
    {unsaved.dialog}
  </div>;
}
