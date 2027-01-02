import { uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import {businessNow} from '../../runtime/businessClock';
/** BB-QUO-3 定价参数 · 报价底价线：按板块设置最低毛利率（带版本与生效日），仅管理层可改；报价保存时冻结适用版本。 */
import React from 'react';
import { Banner, Button, Card, CardHeader, DataTable, Field, FormGrid, Mono, Select, TextArea, TextInput, useToast, type Column } from '../../../../../components/mist';
import { marketBusinessDate, type MarketState } from '../../../../../server/src/shared/mistMarket';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { MARGIN_FLOOR_FAMILY_LABEL, applicableMarginFloor, normalizeMarginPercent, type MarginFloorFamily, type QuoteMarginFloor } from '../../../../../server/src/shared/mistQuotationMarginFloor';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { businessWhen } from './pageKit';
import { FailureNotice } from '../../runtime/FailureNotice';
import { isRevisionConflictError } from './useRevisionLock';
import { useUnsavedGuard } from './useUnsavedGuard';

const FAMILIES: MarginFloorFamily[] = ['garment', 'fabric'];
export function marginFloorDraftProblem(input: { minMarginPercent: string; effectiveFrom: string; reason: string }, today: string) {
  if (normalizeMarginPercent(input.minMarginPercent) === null) return '最低毛利率须为 0–99.99 之间的数字，最多两位小数';
  const effectiveFrom = input.effectiveFrom.trim();
  if (!isCalendarDay(effectiveFrom)) return '请选择生效日';
  if (effectiveFrom < today) return '生效日不能早于今天；参数不追溯已保存报价';
  if (!input.reason.trim()) return '请填写调整原因';
  return '';
}
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
type MarginFloorInput = { family: MarginFloorFamily; minMarginPercent: string; effectiveFrom: string; reason: string };
const emptyMarginFloorInput = (today: string): MarginFloorInput => ({ family: 'garment', minMarginPercent: '', effectiveFrom: today, reason: '' });
const sameMarginFloorInput = (a: MarginFloorInput, b: MarginFloorInput) =>
  a.family === b.family && a.minMarginPercent === b.minMarginPercent && a.effectiveFrom === b.effectiveFrom && a.reason === b.reason;

export function QuoteMarginFloorPanel() {
  const locale = useInterfaceLanguage();
  const w = useMistWorkspace(), session = useMistSession(), toast = useToast();
  const floors: QuoteMarginFloor[] = ((w.state as (typeof w.state & { market?: MarketState }) | null)?.market?.marginFloors) || [];
  const today = marketBusinessDate(businessNow());
  const canAdmin = session.hasPermission('pricing:admin') && !Array.isArray(w.workspace?.access?.manageableCustomerIds);
  const canReadProfit = session.hasPermission('sensitive:profit');
  const canAdminRef = React.useRef(canAdmin);
  canAdminRef.current = canAdmin;
  const [input, setInput] = React.useState<MarginFloorInput>(() => emptyMarginFloorInput(today));
  const [baseline, setBaseline] = React.useState<MarginFloorInput>(() => emptyMarginFloorInput(today));
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
  const workspaceKey = `${session.sessionKey || session.user?.id || ''}\0${w.workspace?.id ?? ''}`;
  const renderedRevision = validRevision(w.workspace?.revision);
  const dirty = canAdmin && !w.pending && !w.pendingCreate && !sameMarginFloorInput(input, baseline);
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
      const fresh = emptyMarginFloorInput(marketBusinessDate(businessNow()));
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
    const fresh = emptyMarginFloorInput(marketBusinessDate(businessNow()));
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

  const problem = marginFloorDraftProblem(input, today);
  const locked = busy || w.saving || !!w.pending || !!w.pendingCreate;
  const blocked = !canAdmin ? '仅管理层（定价管理权限）可修改最低毛利率' : locked ? '正在保存，请稍候' : problem;
  const save = async () => {
    if (!canAdminRef.current || blocked || lockRef.current) return;
    const token = Symbol('margin-floor-save');
    const bound = workspaceKey;
    const boundScopeEpoch = scopeEpochRef.current;
    const opEpoch = ++opEpochRef.current;
    const submitted = input;
    const expectedRevision = dirtyRef.current ? lockedRevisionRef.current : resolveRevision(readLiveRevision());
    lockRef.current = token;
    setBusy(true);
    setError('');
    try {
      const command = { type: 'market.marginFloor.set', payload: { family: submitted.family, minMarginPercent: submitted.minMarginPercent.trim(), effectiveFrom: submitted.effectiveFrom.trim(), reason: submitted.reason.trim() } };
      const receipt = expectedRevision !== undefined
        ? await w.run(command as never, { expectedRevision })
        : await w.run(command as never);
      recordReceipt(expectedRevision, receipt, bound, boundScopeEpoch);
      if (!mountedRef.current || activeKeyRef.current !== bound || scopeEpochRef.current !== boundScopeEpoch || opEpochRef.current !== opEpoch) return;
      if (dirtyRef.current) { unsavedReleaseRef.current(); dirtyRef.current = false; }
      const nextInput = { ...submitted, minMarginPercent: '', reason: '' };
      lockedRevisionRef.current = undefined;
      wasDirtyRef.current = false;
      toast(ui`已设置${uiText(MARGIN_FLOOR_FAMILY_LABEL[submitted.family])}最低毛利率，新保存的报价按此判断`);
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
      setError(e instanceof Error ? e.message : '未能保存最低毛利率');
    } finally {
      if (lockRef.current === token) {
        lockRef.current = null;
        if (mountedRef.current && activeKeyRef.current === bound && scopeEpochRef.current === boundScopeEpoch && opEpochRef.current === opEpoch) setBusy(false);
      }
    }
  };
  const hasFloorValue = (r: Pick<QuoteMarginFloor, 'minMarginPercent'> & { profitMasked?: boolean }) =>
    canReadProfit && !r.profitMasked && r.minMarginPercent !== undefined && r.minMarginPercent !== null && String(r.minMarginPercent).trim() !== '';
  const cols: Column<QuoteMarginFloor>[] = [
    { key: 'family', header: '板块', width: '80px', render: r => uiText(MARGIN_FLOOR_FAMILY_LABEL[r.family]) },
    { key: 'version', header: '版本', width: '64px', render: r => <Mono>V{r.version}</Mono> },
    { key: 'min', header: '最低毛利率', width: '100px', align: 'right', render: r => <span className="mist-num">{hasFloorValue(r) ? `${r.minMarginPercent}%` : uiText('已隐藏')}</span> },
    { key: 'from', header: '生效日', width: '110px', render: r => r.effectiveFrom },
    { key: 'reason', header: '调整原因', hideOnMobile: true, render: r => <span>{hasFloorValue(r) ? r.reason : uiText('已隐藏')}</span> },
    { key: 'by', header: '设置人 / 时间', hideOnMobile: true, render: r => <span>{`${r.createdBy || '—'} · ${businessWhen(r.createdAt)}`}</span> },
  ];
  return <div className="mist-col" data-margin-floors>
    <Banner title={uiText("报价底价线")}>{uiText("条目毛利率 =（单价 − 成本）/ 单价。低于所在板块的最低毛利率即“须审批”，与“低于成本 / 成本未核实”并存。报价保存时冻结当时适用的版本，之后修改参数不影响已保存报价。")}</Banner>
    <section className="mist-grid">{FAMILIES.map(f => { const cur = applicableMarginFloor(floors, f, today), next = floors.filter(x => x.family === f && x.effectiveFrom > today).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))[0];
      return <Card key={f} className="mist-col-6"><CardHeader title={ui`${uiText(MARGIN_FLOOR_FAMILY_LABEL[f])} · 当前适用`} sub={uiText(cur ? `V${cur.version}，${cur.effectiveFrom} 起生效` : (!canReadProfit ? '已隐藏' : '尚未设置：不按底价线判断'))} /><div className="mist-card-body"><span className="mist-h2 mist-num" data-floor-current={f}>{cur ? (hasFloorValue(cur) ? `${cur.minMarginPercent}%` : uiText('已隐藏')) : uiText(!canReadProfit ? '已隐藏' : '未设置')}</span>{next && <p className="mist-sub">{hasFloorValue(next) ? (locale === 'en-US' ? `Upcoming: V${next.version} · ${next.minMarginPercent}% (from ${next.effectiveFrom})` : `待生效：V${next.version} ${next.minMarginPercent}%（${next.effectiveFrom} 起）`) : (locale === 'en-US' ? `Upcoming: V${next.version} (from ${next.effectiveFrom})` : `待生效：V${next.version}（${next.effectiveFrom} 起）`)}</p>}</div></Card>; })}</section>
    <Card><CardHeader title={uiText("设置最低毛利率")} /><div className="mist-card-body mist-col">
      {!canAdmin && <Banner variant="status" tone="warn" title={uiText("只读")}>{uiText("仅管理层（定价管理权限）可修改最低毛利率；你可以查看当前参数与版本记录。")}</Banner>}
      {error && <FailureNotice title={uiText("未能保存")} detail={uiText(error)} />}
      <FormGrid>
        <Field label={uiText("板块")} required><Select aria-label={uiText("底价线板块")} value={input.family} disabled={!canAdmin || locked} options={FAMILIES.map(f => ({ value: f, label: MARGIN_FLOOR_FAMILY_LABEL[f] }))} onChange={e => setInput({ ...input, family: e.target.value as MarginFloorFamily })} /></Field>
        <Field label={uiText("最低毛利率（%）")} required hint={uiText("0–99.99，最多两位小数")}><TextInput aria-label={uiText("最低毛利率")} inputMode="decimal" value={input.minMarginPercent} disabled={!canAdmin || locked} onChange={e => setInput({ ...input, minMarginPercent: e.target.value })} /></Field>
        <Field label={uiText("生效日")} required hint={uiText("不能早于今天，不追溯")}><TextInput aria-label={uiText("底价线生效日")} type="date" min={today} value={input.effectiveFrom} disabled={!canAdmin || locked} onChange={e => setInput({ ...input, effectiveFrom: e.target.value })} /></Field>
        <Field label={uiText("调整原因")} required full><TextArea aria-label={uiText("底价线调整原因")} value={input.reason} disabled={!canAdmin || locked} onChange={e => setInput({ ...input, reason: e.target.value })} /></Field>
      </FormGrid>
      <div className="mist-row"><span className="mist-note" data-floor-reason>{uiText(blocked || '保存后，新保存的报价按此版本判断')}</span><span className="mist-spacer" /><Button variant="primary" loading={busy} disabled={!!blocked} title={uiText(blocked || undefined)} onClick={() => void save()}>{uiText("保存新版本")}</Button></div>
    </div></Card>
    <Card><CardHeader title={uiText("版本记录")} sub={ui`${floors.length} 个版本`} /><DataTable ariaLabel={uiText("最低毛利率版本记录")} rowKey={r => r.id} rows={[...floors].sort((a, b) => a.family.localeCompare(b.family) || b.version - a.version)} columns={cols} empty={uiText("尚未设置最低毛利率")} /></Card>
    {unsaved.dialog}
  </div>;
}
