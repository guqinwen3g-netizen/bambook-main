import { isEnglishCatalogueLoaded, uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import {businessNow} from '../../runtime/businessClock';
/** 定价参数版本：按板块设置标准成本加成率与佣金率（带版本与生效日），仅管理层可改；定价试算保存时冻结适用版本。 */
import React from 'react';
import { Banner, Button, Card, CardHeader, DataTable, Field, FormGrid, Mono, Select, TextArea, TextInput, useToast, type Column } from '../../../../../components/mist';
import { platformBusinessDate } from '../../../../../server/src/shared/mistPlatform';
import { PRICING_PARAM_FAMILY_LABEL, PRICING_PARAM_MAX, applicablePricingParams, normalizePricingPercent, upcomingPricingParams, type PricingParamFamily, type PricingParamVersion } from '../../../../../server/src/shared/mistPricingParams';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { businessWhen } from './pageKit';
import { FailureNotice } from '../../runtime/FailureNotice';

const FAMILIES: PricingParamFamily[] = ['garment', 'fabric'];
export function pricingParamsDraftProblem(input: { profitMargin: string; commissionRate: string; effectiveFrom: string; reason: string }, today: string) {
  if (normalizePricingPercent(input.profitMargin, PRICING_PARAM_MAX.profitMargin) === null) return `标准成本加成率须为 0–${PRICING_PARAM_MAX.profitMargin} 之间的数字，最多两位小数`;
  if (normalizePricingPercent(input.commissionRate, PRICING_PARAM_MAX.commissionRate) === null) return `标准佣金率须为 0–${PRICING_PARAM_MAX.commissionRate} 之间的数字，最多两位小数`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveFrom)) return '请选择生效日';
  if (input.effectiveFrom < today) return '生效日不能早于今天；参数不追溯已保存的定价记录';
  if (!input.reason.trim()) return '请填写调整原因';
  return '';
}
export function PricingParamsPanel() {
  const w = useMistWorkspace(), session = useMistSession(), toast = useToast();
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const rows: PricingParamVersion[] = w.state?.platform.pricingParams || [];
  const today = platformBusinessDate(businessNow());
  const canAdmin = session.hasPermission('pricing:admin');
  const [input, setInput] = React.useState({ family: 'garment' as PricingParamFamily, profitMargin: '', commissionRate: '0', effectiveFrom: today, reason: '' });
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
  const workspaceKey = `${session.user?.id || ''}:${w.workspace?.id || ''}`;
  const activeKeyRef = React.useRef(workspaceKey);
  const mountedRef = React.useRef(true);
  const lockRef = React.useRef<symbol | null>(null);
  const opEpochRef = React.useRef(0);
  activeKeyRef.current = workspaceKey;
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  React.useEffect(() => {
    opEpochRef.current += 1;
    lockRef.current = null;
    setBusy(false);
    setError('');
    setInput({ family: 'garment', profitMargin: '', commissionRate: '0', effectiveFrom: today, reason: '' });
  }, [workspaceKey]);
  const problem = pricingParamsDraftProblem(input, today);
  const blocked = !canAdmin ? '仅管理层（定价管理权限）可修改标准参数' : busy || w.saving || !!w.pending ? '正在保存，请稍候' : problem;
  const reasonText = React.useMemo(
    () => uiText(blocked || '保存后，生效日起的新定价试算按此版本比对'),
    [blocked, locale, englishReady],
  );
  const save = async () => {
    if (blocked || lockRef.current) return;
    const token = Symbol('pricing-params-save');
    const bound = workspaceKey;
    const opEpoch = ++opEpochRef.current;
    lockRef.current = token;
    setBusy(true);
    setError('');
    try {
      await w.run({ type: 'platform.pricingParams.set', payload: { family: input.family, profitMargin: input.profitMargin.trim(), commissionRate: input.commissionRate.trim(), effectiveFrom: input.effectiveFrom, reason: input.reason.trim() } });
      if (!mountedRef.current || activeKeyRef.current !== bound || opEpochRef.current !== opEpoch) return;
      toast(ui`已新增${uiText(PRICING_PARAM_FAMILY_LABEL[input.family])}标准参数版本；已保存的定价记录不变`);
      setInput(v => ({ ...v, profitMargin: '', reason: '' }));
    } catch (e) {
      if (!mountedRef.current || activeKeyRef.current !== bound || opEpochRef.current !== opEpoch) return;
      setError(e instanceof Error ? e.message : '未能保存标准参数');
    } finally {
      if (lockRef.current === token) {
        lockRef.current = null;
        if (mountedRef.current && activeKeyRef.current === bound && opEpochRef.current === opEpoch) setBusy(false);
      }
    }
  };
  const cols: Column<PricingParamVersion>[] = React.useMemo(() => [
    { key: 'family', header: '板块', width: '80px', render: r => uiText(PRICING_PARAM_FAMILY_LABEL[r.family]) },
    { key: 'version', header: '版本', width: '64px', render: r => <Mono>V{r.version}</Mono> },
    { key: 'markup', header: '成本加成率', width: '100px', align: 'right', render: r => <span className="mist-num">{r.profitMargin}%</span> },
    { key: 'commission', header: '佣金率', width: '90px', align: 'right', render: r => <span className="mist-num">{r.commissionRate}%</span> },
    { key: 'from', header: '生效日', width: '110px', render: r => r.effectiveFrom },
    { key: 'reason', header: '调整原因', hideOnMobile: true, render: r => r.reason },
    { key: 'by', header: '设置人 / 时间', hideOnMobile: true, render: r => `${r.createdBy || '—'} · ${businessWhen(r.createdAt)}` },
  ], [locale, englishReady]);
  return <div className="mist-col" data-pricing-params>
    <Banner title={uiText("标准参数")}>{uiText("按板块设定标准成本加成率与佣金率。定价试算保存时按订单类型冻结当天适用的版本；加成率低于标准须写偏离理由。汇率、退税率与采购成本是单笔事实，每次试算按依据填写。")}</Banner>
    <section className="mist-grid">{FAMILIES.map(f => { const cur = applicablePricingParams(rows, f, today), next = upcomingPricingParams(rows, f, today);
      return <Card key={f} className="mist-col-6"><CardHeader title={ui`${uiText(PRICING_PARAM_FAMILY_LABEL[f])} · 当前适用`} sub={uiText(cur ? `V${cur.version}，${cur.effectiveFrom} 起生效` : '尚未设置：试算不做标准比对')} /><div className="mist-card-body"><span className="mist-h2 mist-num" data-params-current={f}>{uiText(cur ? `加成 ${cur.profitMargin}% · 佣金 ${cur.commissionRate}%` : '未设置')}</span>{next && <p className="mist-sub">{ui`待生效：V${next.version} 加成 ${next.profitMargin}% · 佣金 ${next.commissionRate}%（${next.effectiveFrom} 起）`}</p>}</div></Card>; })}</section>
    <Card><CardHeader title={uiText("新增参数版本")} sub={uiText("新增一个版本，不改写旧版本；改动留痕。")} /><div className="mist-card-body mist-col">
      {!canAdmin && <Banner variant="status" tone="warn" title={uiText("只读")}>{uiText("仅管理层（定价管理权限）可修改标准参数；你可以查看当前参数与版本记录。")}</Banner>}
      {error && <FailureNotice title={uiText("未能保存")} detail={uiText(error)} />}
      <FormGrid>
        <Field label={uiText("板块")} required><Select aria-label={uiText("参数板块")} value={input.family} disabled={!canAdmin || busy} options={FAMILIES.map(f => ({ value: f, label: PRICING_PARAM_FAMILY_LABEL[f] }))} onChange={e => setInput({ ...input, family: e.target.value as PricingParamFamily })} /></Field>
        <Field label={uiText("标准成本加成率（%）")} required hint={ui`0–${PRICING_PARAM_MAX.profitMargin}，最多两位小数`}><TextInput aria-label={uiText("标准成本加成率")} inputMode="decimal" value={input.profitMargin} disabled={!canAdmin || busy} onChange={e => setInput({ ...input, profitMargin: e.target.value })} /></Field>
        <Field label={uiText("标准佣金率（%）")} required hint={ui`0–${PRICING_PARAM_MAX.commissionRate}；无代理填 0`}><TextInput aria-label={uiText("标准佣金率")} inputMode="decimal" value={input.commissionRate} disabled={!canAdmin || busy} onChange={e => setInput({ ...input, commissionRate: e.target.value })} /></Field>
        <Field label={uiText("生效日")} required hint={uiText("不能早于今天，不追溯")}><TextInput aria-label={uiText("参数生效日")} type="date" value={input.effectiveFrom} disabled={!canAdmin || busy} onChange={e => setInput({ ...input, effectiveFrom: e.target.value })} /></Field>
        <Field label={uiText("调整原因")} required full><TextArea aria-label={uiText("参数调整原因")} value={input.reason} disabled={!canAdmin || busy} onChange={e => setInput({ ...input, reason: e.target.value })} /></Field>
      </FormGrid>
      <div className="mist-row"><span className="mist-note" data-params-reason>{reasonText}</span><span className="mist-spacer" /><Button variant="primary" loading={busy} disabled={!!blocked} title={uiText(blocked || undefined)} onClick={() => void save()}>{uiText("保存参数版本")}</Button></div>
    </div></Card>
    <Card><CardHeader title={uiText("版本记录")} sub={ui`${rows.length} 个版本`} /><DataTable ariaLabel={uiText("定价参数版本记录")} rowKey={r => r.id} rows={[...rows].sort((a, b) => a.family.localeCompare(b.family) || b.version - a.version)} columns={cols} empty={uiText("尚未设置标准参数")} /></Card>
  </div>;
}
