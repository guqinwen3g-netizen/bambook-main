import { isRecognizedMistInvoice } from '../../../../server/src/shared/mistWorkspacePure';
import { mistInvoiceCustomerId } from '../../../../server/src/shared/mistOpeningBalance';
import { businessInputInstant } from '../runtime/businessClock';
import { interfaceLocale } from '../../../../services/interfaceLanguage';
import { uiText, ui } from '../../../../services/interfaceLanguage';
/** 客户档案补充：跟进记录、商机与邮件（只读汇总）。全部来自公司状态，命令写入服务端。 */
import React from 'react';
import { ArrowRight, CalendarClock, FilePlus2, Flag, Mail, MessageSquarePlus, Pencil, Plus, Receipt, Target, XCircle } from 'lucide-react';
import { Banner, Button, Card, CardHeader, DataTable, Drawer, EmptyState, Facts, Pill, StageProgress, SummaryBar, Timeline, type Tone } from '../../../../components/mist';
import type { MistCustomer, MistState } from '../../../../server/src/shared/mistWorkspace';
import { CRM_COLLECTION_LEVEL_LABEL, CRM_LINK_LABEL, CRM_METHOD_LABEL, CRM_STAGE_LABEL, crmLinkTarget, type CrmFollowUp, type CrmLink, type CrmOpportunity, type CrmStage } from '../../../../server/src/shared/mistCrm';
import { ModuleEditorDialog, type ModuleEditorSpec } from './modules/ModuleWorkbench';
import { emptyOption, field, localNow, text } from './modules/fulfillmentKit';
import { useMistWorkspace } from '../runtime/workspace';
import { useOptionalMistSession } from '../runtime/auth';
import { defaultMemberId, memberSelectOptions, workspaceMembers } from '../runtime/members';
import { useNav } from '../nav';
import { fmt } from '../data';
import { CURRENCIES, withCurrent } from '../runtime/tradeOptions';

export function quoteOriginStorageKey(userId: string | null | undefined, workspaceId: string | null | undefined): string | null {
  const uid = typeof userId === 'string' ? userId.trim() : '';
  const wid = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  return uid && wid ? `bambook:mist:quote-origin:${uid}:${wid}` : null;
}
const STAGE_TONE: Record<CrmStage, Tone> = { intent: 'neutral', sampling: 'accent', quoting: 'ai', won: 'ok', lost: 'bad' };
const OPEN: CrmStage[] = ['intent', 'sampling', 'quoting'];
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
type LockSnapshot = { scope: string; epoch: number; expectedRevision: number | undefined };
function useRevisionLock(scopeKey: string, renderedRevision: number | undefined, onScopeChange?: () => void) {
  const [, bump] = React.useState(0);
  const mountedRef = React.useRef(true);
  const activeScopeRef = React.useRef(scopeKey);
  const prevScopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const onScopeChangeRef = React.useRef(onScopeChange);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  React.useLayoutEffect(() => {
    onScopeChangeRef.current = onScopeChange;
  });
  React.useLayoutEffect(() => {
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      activeScopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      renderedRevisionRef.current = renderedRevision;
      onScopeChangeRef.current?.();
      return;
    }
    renderedRevisionRef.current = renderedRevision;
    if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
  }, [scopeKey, renderedRevision]);
  const isCurrent = (boundScope: string, capturedEpoch: number) =>
    mountedRef.current && activeScopeRef.current === boundScope && scopeEpochRef.current === capturedEpoch;
  const resolveRevision = (liveInput: number | undefined): number | undefined => {
    const live = validRevision(liveInput);
    const consumed = consumedRevisionRef.current;
    const activeConsumed = consumed !== undefined && live !== undefined && live > consumed ? undefined : consumed;
    const ack = ackRevisionRef.current;
    const candidate = live !== undefined && ack !== undefined ? Math.max(live, ack) : (ack ?? live);
    if (activeConsumed !== undefined && candidate !== undefined && candidate <= activeConsumed) return undefined;
    return candidate;
  };
  const capture = (): LockSnapshot => ({
    scope: activeScopeRef.current,
    epoch: scopeEpochRef.current,
    expectedRevision: resolveRevision(renderedRevisionRef.current),
  });
  const recordReceipt = (sentRevision: number | undefined, receipt: unknown, boundScope: string, capturedEpoch: number) => {
    if (!isCurrent(boundScope, capturedEpoch)) return;
    const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
    let changed = false;
    if (nextRev !== undefined) {
      const prevAck = ackRevisionRef.current;
      const effective = prevAck !== undefined && prevAck > nextRev ? prevAck : nextRev;
      if (ackRevisionRef.current !== effective) { ackRevisionRef.current = effective; changed = true; }
      if (consumedRevisionRef.current !== undefined && effective > consumedRevisionRef.current) { consumedRevisionRef.current = undefined; changed = true; }
    } else if (sentRevision !== undefined) {
      const nextConsumed = consumedRevisionRef.current !== undefined ? Math.max(consumedRevisionRef.current, sentRevision) : sentRevision;
      if (consumedRevisionRef.current !== nextConsumed) { consumedRevisionRef.current = nextConsumed; changed = true; }
      if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= nextConsumed) { ackRevisionRef.current = undefined; changed = true; }
    }
    if (changed) bump(n => n + 1);
  };
  return { isCurrent, capture, recordReceipt };
}
const when = (at: string) => { const d = new Date(at); return Number.isFinite(d.getTime()) ? d.toLocaleString(interfaceLocale(), {timeZone:'Asia/Shanghai',  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'; };
const linkValue = (link: CrmLink | null) => link ? `${link.kind}:${link.id}` : '';
const parseLink = (value: string): CrmLink | null => { const [kind, ...rest] = value.split(':'); return kind && rest.length ? { kind: kind as CrmLink['kind'], id: rest.join(':') } : null; };

const CRM_AMOUNT_PATTERN = /^\d{1,12}(?:\.(\d{1,2}))?$/;
function parseMinorUnits(raw: unknown): bigint | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  if (typeof raw === 'number' && !Number.isFinite(raw)) return null;
  const trimmed = String(raw).trim();
  const match = CRM_AMOUNT_PATTERN.exec(trimmed);
  if (!match) return null;
  const [whole, frac = ''] = trimmed.split('.');
  return BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
}

function formatMinorUnits(cents: bigint): string | null {
  if (cents > BigInt(Number.MAX_SAFE_INTEGER) || cents < BigInt(Number.MIN_SAFE_INTEGER)) return null;
  return fmt(Number(cents) / 100, 2);
}

/** 找出预计金额格式非法（须为非负、整数 1–12 位、最多两位小数）且仍在进行中的商机。 */
function invalidOpenOpportunities(rows: CrmOpportunity[]) {
  return rows.filter(row => OPEN.includes(row.stage) && parseMinorUnits(row.amount) === null);
}

/** 未结束商机按币种分别合计，绝不跨币种相加；超出 JS 安全整数时返回 NaN 由 UI 显示 —。 */
export function openOpportunityTotals(rows: CrmOpportunity[]) {
  const totals = new Map<string, { cents: bigint; count: number }>();
  for (const row of rows) if (OPEN.includes(row.stage)) {
    const cents = parseMinorUnits(row.amount);
    if (cents === null) continue;
    const prev = totals.get(row.currency) || { cents: 0n, count: 0 }; totals.set(row.currency, { cents: prev.cents + cents, count: prev.count + 1 });
  }
  return [...totals.entries()].map(([currency, value]) => ({
    currency,
    amount: value.cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value.cents) / 100 : Number.NaN,
    count: value.count,
  }));
}

function linkOptions(state: MistState, customerId: string, withOpportunity = true) {
  return [
    ...(withOpportunity ? state.crm.opportunities.filter(row => row.customerId === customerId).map(row => ({ value: `opportunity:${row.id}`, label: `商机 · ${row.title}` })) : []),
    ...state.devs.filter(row => row.customerId === customerId).map(row => ({ value: `development:${row.id}`, label: `开发案 · ${row.code} ${row.name}` })),
    ...state.market.quotations.filter(row => row.customerId === customerId).map(row => ({ value: `quotation:${row.id}`, label: `报价 · ${row.code}` })),
    ...state.orders.filter(row => row.customerId === customerId).map(row => ({ value: `order:${row.id}`, label: `订单 · ${row.code}` })),
    // Receivables of this customer (order, development fee, sample fee and opening balance), so collection calls can be recorded here too.
    ...state.invoices.filter(row => isRecognizedMistInvoice(row) && row.open > 0 && mistInvoiceCustomerId(state, row) === customerId).map(row => ({ value: `invoice:${row.id}`, label: `应收 · ${row.code} · ${row.open} ${row.currency}` })),
  ];
}

export function FollowUpPanel({ customer, state, can, compact, openSignal, onOpenSignalConsumed }: { customer: MistCustomer; state: MistState; can: boolean; compact?: boolean; openSignal?: number; onOpenSignalConsumed?: () => void }) {
  const work = useMistWorkspace(), { go } = useNav(), session = useOptionalMistSession();
  const [dialog, setDialog] = React.useState<ModuleEditorSpec | null>(null);
  const lastSignal = React.useRef(0);
  const scopeKey = `${session?.sessionKey ?? session?.user?.id ?? ''}\0${work.workspace?.id ?? ''}\0${customer.id}`;
  const renderedRevision = validRevision(work.workspace?.revision);
  const liveWorkRef = React.useRef(work);
  React.useLayoutEffect(() => { liveWorkRef.current = work; }, [work]);
  const lock = useRevisionLock(scopeKey, renderedRevision, () => { setDialog(null); });
  const runWithLock = async (command: Parameters<typeof work.run>[0], snap: LockSnapshot) => {
    if (!lock.isCurrent(snap.scope, snap.epoch)) throw new Error('当前上下文已切换，请重新操作');
    const runFn = liveWorkRef.current.run;
    const receipt = snap.expectedRevision !== undefined
      ? await runFn(command, { expectedRevision: snap.expectedRevision })
      : await runFn(command);
    if (!lock.isCurrent(snap.scope, snap.epoch)) return undefined;
    lock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
    return receipt;
  };
  const rows = state.crm.followUps.filter(row => row.customerId === customer.id);
  const voidSpec = (row: CrmFollowUp, snap: LockSnapshot): ModuleEditorSpec => ({ title: '作废跟进记录', submitLabel: '作废', submitVariant: 'danger', fields: [field('reason', '作废原因', 'textarea')], initialValues: { reason: '' }, submit: v => runWithLock({ type: 'crm.followUp.void', payload: { id: row.id, reason: text(v, 'reason') } }, snap) });
  const nextOpen = rows.filter(row => !row.voided).map(row => state.tasks.find(task => task.id === row.nextTaskId)).filter(task => task && !task.done).sort((a, b) => a!.due.localeCompare(b!.due))[0];
  const spec = (snap: LockSnapshot): ModuleEditorSpec => ({ title: '记录跟进', submitLabel: '保存跟进', description: customer.name,
    fields: [field('method', '方式', 'select', true, Object.entries(CRM_METHOD_LABEL).map(([value, label]) => ({ value, label }))), field('at', '实际时间', 'datetime-local'), field('content', '跟进内容', 'textarea'), { ...field('nextDate', '下次跟进日', 'date', false), hint: '留空表示暂不安排' }, field('link', '关联对象', 'select', false, [{ value: '', label: '不关联' }, ...linkOptions(state, customer.id)])],
    initialValues: { method: 'call', at: localNow(), content: '', nextDate: '', link: '' },
    submit: v => runWithLock({ type: 'crm.followUp.save', payload: { customerId: customer.id, method: text(v, 'method') as CrmFollowUp['method'], content: text(v, 'content'), at: businessInputInstant(text(v, 'at')), nextDate: text(v, 'nextDate'), link: parseLink(text(v, 'link')) } }, snap) });
  React.useEffect(() => { if (!can) setDialog(null); }, [can]);
  React.useEffect(() => {
    if (openSignal && openSignal !== lastSignal.current) {
      lastSignal.current = openSignal;
      if (can) setDialog(spec(lock.capture()));
      onOpenSignalConsumed?.();
    }
  }, [openSignal, can]);
  const shown = compact ? rows.slice(0, 4) : rows;
  const target = (row: CrmFollowUp) => row.link ? crmLinkTarget(state, customer.id, row.link) : null;
  return <Card>
    <CardHeader title={uiText("跟进记录")} sub={uiText(nextOpen ? `下次跟进 ${nextOpen.due}` : rows.length ? '没有待跟进安排' : undefined)} tools={can ? <Button size="sm" icon={MessageSquarePlus} onClick={() => setDialog(spec(lock.capture()))}>{uiText("记录跟进")}</Button> : undefined} />
    {shown.length ? <Timeline events={shown.map(row => { const t = target(row); return { avatar: row.actor?.trim() || undefined, who: `${row.actor} · ${uiText(CRM_METHOD_LABEL[row.method])}`, when: when(row.at), text: <span className="mist-col" style={{ gap: 4 }}><span style={{ whiteSpace: 'pre-wrap', ...(row.voided ? { textDecoration: 'line-through' } : {}) }}>{row.content}</span>{row.voided ? <span className="mist-note">{uiText('已作废：')}{row.voided.reason}</span> : can && <span><Button size="sm" variant="quiet" onClick={() => setDialog(voidSpec(row, lock.capture()))}>{uiText('作废')}</Button></span>}{(t || row.nextDate || row.collection) && <span className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}>{t && row.link && <Pill tone="accent">{uiText(CRM_LINK_LABEL[row.link.kind])} · {uiText(t.label)}</Pill>}{row.collection && <Pill tone={row.collection.level === 3 ? 'bad' : 'warn'}>{uiText(CRM_COLLECTION_LEVEL_LABEL[row.collection.level])}{row.collection.promisedDate ? (row.collection.promisedAmount?.trim() ? uiText(` · 承诺 ${row.collection.promisedDate} 付 ${row.collection.promisedAmount.trim()} ${row.collection.currency}`) : ` · ${ui`承诺 ${row.collection.promisedDate}`}`) : ''}</Pill>}{row.nextDate && <Pill tone={state.tasks.find(task => task.id === row.nextTaskId)?.done ? 'ok' : 'warn'}><CalendarClock size={12} />{uiText(" 下次 ")}{row.nextDate}</Pill>}</span>}</span> }; })} />
      : <EmptyState compact icon={MessageSquarePlus} title={uiText("还没有跟进记录")} />}
    {compact && rows.length > shown.length && <div style={{ padding: '0 20px 16px' }}><Button variant="quiet" size="sm" onClick={() => go('crm', customer.id, { customerId: customer.id, section: 'followups' })}>{uiText("查看全部 ")}{rows.length}{uiText(" 条")}</Button></div>}
    <ModuleEditorDialog spec={dialog} onClose={() => setDialog(null)} />
  </Card>;
}

export function OpportunityPanel({ customer, state, can }: { customer: MistCustomer; state: MistState; can: boolean }) {
  const work = useMistWorkspace(), { saving, workspace } = work, { go } = useNav(), session = useOptionalMistSession();
  const members = workspaceMembers(workspace, state, session?.user);
  const [dialog, setDialog] = React.useState<ModuleEditorSpec | null>(null), [picked, setPicked] = React.useState<string | null>(null);
  const scopeKey = `${session?.sessionKey ?? session?.user?.id ?? ''}\0${workspace?.id ?? ''}\0${customer.id}`;
  const renderedRevision = validRevision(workspace?.revision);
  const liveWorkRef = React.useRef(work);
  React.useLayoutEffect(() => { liveWorkRef.current = work; }, [work]);
  const lock = useRevisionLock(scopeKey, renderedRevision, () => { setDialog(null); setPicked(null); });
  const runWithLock = async (command: Parameters<typeof work.run>[0], snap: LockSnapshot) => {
    if (!lock.isCurrent(snap.scope, snap.epoch)) throw new Error('当前上下文已切换，请重新操作');
    const runFn = liveWorkRef.current.run;
    const receipt = snap.expectedRevision !== undefined
      ? await runFn(command, { expectedRevision: snap.expectedRevision })
      : await runFn(command);
    if (!lock.isCurrent(snap.scope, snap.epoch)) return undefined;
    lock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
    return receipt;
  };
  React.useEffect(() => { if (!can) setDialog(null); }, [can]);
  const rows = state.crm.opportunities.filter(row => row.customerId === customer.id).sort((a, b) => Number(OPEN.includes(b.stage)) - Number(OPEN.includes(a.stage)) || a.expectedDate.localeCompare(b.expectedDate));
  const selected = rows.find(row => row.id === picked);
  const totals = openOpportunityTotals(rows);
  const invalidOpen = invalidOpenOpportunities(rows);
  const pickOptions = (kind: 'development' | 'quotation' | 'order') => [emptyOption, ...linkOptions(state, customer.id, false).filter(option => option.value.startsWith(kind + ':')).map(option => ({ value: option.value.split(':').slice(1).join(':'), label: option.label }))];
  const editSpec = (row: CrmOpportunity | undefined, snap: LockSnapshot): ModuleEditorSpec => ({ title: row ? '编辑商机' : '新建商机', submitLabel: row ? '保存商机' : '建立商机', description: customer.name,
    fields: [field('title', '商机名称'), field('domain', '业务板块', 'select', true, [{ value: 'garment', label: '成衣' }, { value: 'fabric', label: '面料' }]), { ...field('amount', '预计金额'), hint: '最多两位小数' }, { ...field('currency', '币种', 'choice', true, withCurrent(CURRENCIES, customer.currency)), strict: true }, field('expectedDate', '预计成交日', 'date'), { ...field('ownerId', '负责人', 'select', true, memberSelectOptions(members, { current: row ? { id: row.ownerId, name: row.owner } : undefined })) },
      // mar21：一个商机可关联多轮开发、报价与多张订单，逐项勾选。
      ...(['development', 'quotation', 'order'] as const).flatMap(kind => pickOptions(kind).filter(o => o.value).map(o => ({ ...field(`${kind}:${o.value}`, `${({ development: '开发案', quotation: '报价', order: '订单' })[kind]} · ${o.label}`, 'checkbox', false) }))), field('note', '说明', 'textarea', false)],
    initialValues: { title: row?.title || '', domain: row?.domain || 'garment', amount: row?.amount || '', currency: row?.currency || customer.currency, expectedDate: row?.expectedDate || '', ownerId: row?.ownerId || (members.some(m => m.id === customer.ownerId) ? customer.ownerId : defaultMemberId(members, session?.user?.id)), ...Object.fromEntries([...(row?.devIds || []).map(id => `development:${id}`), ...(row?.quotationIds || []).map(id => `quotation:${id}`), ...(row?.orderIds || []).map(id => `order:${id}`)].map(k => [k, true])), orderId: row?.orderIds[0] || '', note: row?.note || '' },
    submit: async v => { const amount = text(v, 'amount'); if (parseMinorUnits(amount) === null) throw new Error(uiText('预计金额须为最多两位小数的非负数')); const pickedIds = (kind: string) => Object.keys(v).filter(k => k.startsWith(kind + ':') && v[k] === true).map(k => k.slice(kind.length + 1)); const receipt = await runWithLock({ type: 'crm.opportunity.save', payload: { ...(row ? { id: row.id } : {}), input: { customerId: customer.id, title: text(v, 'title'), domain: text(v, 'domain') as CrmOpportunity['domain'], amount, currency: text(v, 'currency'), expectedDate: text(v, 'expectedDate'), ownerId: text(v, 'ownerId'), note: text(v, 'note'), devIds: pickedIds('development'), quotationIds: pickedIds('quotation'), orderIds: pickedIds('order') } } }, snap); if (!lock.isCurrent(snap.scope, snap.epoch)) return; const id = (receipt as { result?: { id?: unknown } } | undefined)?.result?.id; if (typeof id === 'string') setPicked(id); } });
  const reopenSpec = (row: CrmOpportunity, snap: LockSnapshot): ModuleEditorSpec => ({ title: `重新打开 ${row.title}`, submitLabel: '重新打开', fields: [field('stage', '重开阶段', 'select', true, (['intent', 'sampling', 'quoting'] as const).map(value => ({ value, label: CRM_STAGE_LABEL[value] }))), field('note', '重开原因', 'textarea')], initialValues: { stage: 'quoting', note: '' },
    submit: v => runWithLock({ type: 'crm.opportunity.reopen', payload: { id: row.id, stage: text(v, 'stage') as 'intent' | 'sampling' | 'quoting', note: text(v, 'note') } }, snap) });
  const stageSpec = (row: CrmOpportunity, stage: CrmStage, snap: LockSnapshot): ModuleEditorSpec => ({ title: `${row.title} · ${stage === 'lost' ? '标记流失' : `推进到${CRM_STAGE_LABEL[stage]}`}`, submitLabel: stage === 'lost' ? '确认流失' : '确认推进', description: stage === 'won' ? '已关联实际订单，确认后商机结束。' : stage === 'lost' ? '流失后商机结束，原因会保留在阶段记录中。' : '阶段变更会留下记录。',
    fields: [{ ...field('note', stage === 'lost' ? '流失原因' : '说明', 'textarea', stage === 'lost' || (stage === 'quoting' && !row.quotationIds.length)), ...(stage === 'quoting' && !row.quotationIds.length ? { hint: '未关联报价时须说明报价依据' } : {}) }], initialValues: { note: '' },
    submit: v => runWithLock({ type: 'crm.opportunity.stage', payload: { id: row.id, stage, note: text(v, 'note') } }, snap) });
  const next = (row: CrmOpportunity): CrmStage | null => row.stage === 'intent' ? 'sampling' : row.stage === 'sampling' ? 'quoting' : row.stage === 'quoting' ? 'won' : null;
  const canDev = session ? session.hasPermission('products:write') : true;
  const canQuote = session ? session.hasPermission('quotations:write') : true;
  const approvedVersionFor = (row: CrmOpportunity) => {
    for (const devId of [...row.devIds].reverse()) {
      const dev = state.devs.find(d => d.id === devId);
      if (!dev || dev.closure?.kind === 'cancelled') continue;
      const candidates = state.versions.filter(v => v.devId === devId);
      const current = dev.currentVersionId ? candidates.find(v => v.id === dev.currentVersionId) : undefined;
      const picked = [current, ...candidates.slice().reverse()].find(v => v?.confirmations.at(-1)?.result === 'approved');
      if (picked) return picked;
    }
    return undefined;
  };
  return <Card>
    <CardHeader title={uiText("商机")} sub={uiText(rows.length ? `${rows.filter(row => OPEN.includes(row.stage)).length} 个进行中` : undefined)} tools={can ? <Button size="sm" icon={Plus} onClick={() => setDialog(editSpec(undefined, lock.capture()))}>{uiText("新建商机")}</Button> : undefined} />
    {totals.length > 0 && <div style={{ padding: '0 20px 12px' }}><SummaryBar items={totals.map(t => ({ label: ui`进行中 · ${t.currency}`, value: Number.isFinite(t.amount) ? fmt(t.amount, 2) : '—', unit: t.currency, hint: ui`${t.count} 个商机` }))} /></div>}
    {invalidOpen.length > 0 && <div style={{ padding: '0 20px 12px' }}><Banner variant="status" tone="warn" title={ui`${invalidOpen.length} 个进行中商机金额格式无效，未计入合计`}>{invalidOpen.map(row => row.title).join(interfaceLocale() === 'en-US' ? ', ' : '、')}</Banner></div>}
    <DataTable ariaLabel={uiText("客户商机")} rows={rows} rowKey={row => row.id} selectedKey={selected?.id} onRowClick={row => setPicked(row.id)} density="comfy"
      empty={<EmptyState compact icon={Target} title={uiText("还没有商机")} />}
      columns={[
        { key: 'title', header: '商机', width: 'minmax(180px,2fr)', render: row => <div className="mist-col" style={{ gap: 2 }}><b className="mist-cell-strong">{row.title}</b><small className="mist-muted">{uiText(row.domain === 'fabric' ? '面料' : '成衣')} · {row.owner}</small></div> },
        { key: 'stage', header: '阶段', width: '130px', render: row => <div className="mist-col" style={{ gap: 6 }}>{row.stage !== 'lost' && <StageProgress total={4} current={Math.min(3, OPEN.indexOf(row.stage) + (row.stage === 'won' ? 4 : 0))} />}<Pill tone={STAGE_TONE[row.stage]}>{uiText(CRM_STAGE_LABEL[row.stage])}</Pill></div> },
        { key: 'amount', header: '预计金额', width: '130px', align: 'right', render: row => { const minor = parseMinorUnits(row.amount); const formatted = minor !== null ? formatMinorUnits(minor) : null; return <b className="mist-num">{formatted ?? '—'} <span className="mist-muted">{row.currency}</span></b>; } },
        { key: 'date', header: '预计成交', width: '96px', hideOnMobile: true, render: row => row.expectedDate },
      ]} />
    <Drawer open={!!selected} onClose={() => setPicked(null)} title={selected ? <>{selected.title}</> : uiText('商机')} sub={selected ? <>{customer.name} · {uiText(CRM_STAGE_LABEL[selected.stage])}</> : undefined} size="lg">
      {selected && <OpportunityDetail row={selected} state={state} customer={customer} can={can} canDev={canDev} canQuote={canQuote} busy={saving} next={next(selected)}
        onEdit={() => setDialog(editSpec(selected, lock.capture()))} onStage={stage => setDialog(stageSpec(selected, stage, lock.capture()))} onReopen={() => setDialog(reopenSpec(selected, lock.capture()))}
        onDevelop={() => go('development/new', undefined, { customerId: customer.id, section: selected.domain })}
        onQuote={() => {
          const approved = approvedVersionFor(selected);
          const nextSection = approved ? 'version:' + approved.id : 'new-for-customer';
          const originKey = quoteOriginStorageKey(session?.user?.id, workspace?.id);
          try {
            if (originKey && typeof sessionStorage !== 'undefined') {
              sessionStorage.setItem(originKey, JSON.stringify({ kind: 'crm-opportunity', customerId: customer.id, section: nextSection }));
            }
          } catch { /* ignore storage errors */ }
          go('quotations', undefined, { customerId: customer.id, section: nextSection });
        }}
        onOpen={(view, id) => go(view, id, { customerId: customer.id })} />}
    </Drawer>
    <ModuleEditorDialog spec={dialog} onClose={() => setDialog(null)} />
  </Card>;
}

function OpportunityDetail({ row, state, customer, can, canDev, canQuote, busy, next, onEdit, onStage, onReopen, onDevelop, onQuote, onOpen }: { row: CrmOpportunity; state: MistState; customer: MistCustomer; can: boolean; canDev: boolean; canQuote: boolean; busy: boolean; next: CrmStage | null; onEdit: () => void; onStage: (stage: CrmStage) => void; onReopen: () => void; onDevelop: () => void; onQuote: () => void; onOpen: (view: string, id: string) => void }) {
  const open = OPEN.includes(row.stage);
  const links: CrmLink[] = [...row.devIds.map(id => ({ kind: 'development' as const, id })), ...row.quotationIds.map(id => ({ kind: 'quotation' as const, id })), ...row.orderIds.map(id => ({ kind: 'order' as const, id }))];
  const wonReason = next === 'won' && !row.orderIds.length ? '请先在编辑中关联实际订单' : '';
  return <div className="mist-col" style={{ gap: 16 }}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={STAGE_TONE[row.stage]}>{uiText(CRM_STAGE_LABEL[row.stage])}</Pill><Pill>{uiText(row.domain === 'fabric' ? '面料业务' : '成衣业务')}</Pill></div>
    {!open && <Banner variant="status" tone={row.stage === 'won' ? 'ok' : 'neutral'} title={uiText(row.stage === 'won' ? '已下单 · 商机结束' : '已流失 · 商机结束')}>{uiText(row.stage === 'lost' ? `流失原因：${row.lossReason}` : '后续请在关联订单中跟进。')}</Banner>}
    {can && !open && <div className="mist-row"><Button disabled={busy} onClick={onReopen}>{uiText('重新打开')}</Button></div>}
    {can && open && <div className="mist-col" style={{ gap: 6 }}>
      <div className="mist-row mist-module-actions" style={{ flexWrap: 'wrap' }}>
        {next && <Button variant="primary" icon={ArrowRight} disabled={busy || !!wonReason} title={uiText(wonReason || undefined)} onClick={() => onStage(next)}>{ui`推进到${uiText(CRM_STAGE_LABEL[next])}`}</Button>}
        <Button icon={Pencil} disabled={busy} onClick={onEdit}>{uiText("编辑 / 关联")}</Button>
        {canDev && <Button icon={FilePlus2} onClick={onDevelop}>{uiText("发起开发")}</Button>}
        {canQuote && <Button icon={Receipt} onClick={onQuote}>{uiText("发起报价")}</Button>}
        <Button icon={XCircle} disabled={busy} onClick={() => onStage('lost')}>{uiText("标记流失")}</Button>
      </div>
      {wonReason && <span className="mist-note">{uiText("推进到已下单：")}{uiText(wonReason)}</span>}
    </div>}
    <Facts items={[{ label: '预计金额', value: (() => { const minor = parseMinorUnits(row.amount); const formatted = minor !== null ? formatMinorUnits(minor) : null; return formatted !== null ? `${formatted} ${row.currency}` : '—'; })() }, { label: '预计成交日', value: row.expectedDate }, { label: '负责人', value: row.owner }, { label: '最后更新', value: when(row.updatedAt) }]} />
    {row.note && <p className="mist-sub" style={{ whiteSpace: 'pre-wrap' }}>{row.note}</p>}
    <section className="mist-col" style={{ gap: 6 }}>
      <span className="mist-eyebrow">{uiText("关联业务")}</span>
      {links.length ? links.map(link => { const t = crmLinkTarget(state, customer.id, link); return <div key={link.kind + link.id} className="mist-row" style={{ gap: 8 }}><Pill>{uiText(CRM_LINK_LABEL[link.kind])}</Pill>{t ? <Button variant="quiet" size="sm" onClick={() => onOpen(t.view, t.id)}>{uiText(t.label)}</Button> : <span className="mist-muted">{uiText("对象已不可用")}</span>}</div>; }) : <span className="mist-note">{uiText("尚未关联开发案、报价或订单。")}</span>}
    </section>
    <section className="mist-col" style={{ gap: 6 }}>
      <span className="mist-eyebrow">{uiText("阶段记录")}</span>
      <Timeline events={[...row.history].reverse().map(h => ({ who: h.actor, when: when(h.at), text: `${h.from ? `${uiText(CRM_STAGE_LABEL[h.from])} → ` : ''}${uiText(CRM_STAGE_LABEL[h.to])}${h.note ? ` · ${h.note}` : ''}` }))} />
    </section>
  </div>;
}

export function CustomerMailPanel({ customer, state }: { customer: MistCustomer; state: MistState }) {
  const { go } = useNav();
  const emails = new Set(state.contacts.filter(c => c.customerId === customer.id && c.email).map(c => c.email.toLowerCase()));
  const rows = (state.email?.messages || []).filter(m => m.folder !== 'trash' && (m.links.some(link => link.kind === 'customer' && link.id === customer.id) || emails.has(m.from.address.toLowerCase()) || m.to.some(to => emails.has(to.address.toLowerCase())))).sort((a, b) => b.at.localeCompare(a.at));
  const connected = (state.email?.accounts || []).length > 0;
  return <Card><CardHeader title={uiText("邮件")} sub={uiText("已关联该客户、或与其联系人往来的邮件")} tools={<Button size="sm" variant="quiet" icon={Mail} onClick={() => go('emails')}>{uiText("打开智能邮箱")}</Button>} />
    <DataTable ariaLabel={uiText("客户邮件")} rows={rows} rowKey={m => m.id} onRowClick={m => go('emails', m.id)} density="comfy"
      empty={<EmptyState compact icon={Mail} title={uiText(connected ? '还没有往来邮件' : '未接入任何邮箱')} description={uiText(connected ? '在智能邮箱中把邮件关联到该客户，或为联系人填写邮箱。' : '管理员接入邮箱后，与该客户联系人的往来邮件会出现在这里。')} />}
      columns={[
        { key: 'subject', header: '主题', width: 'minmax(200px,2fr)', render: m => <div className="mist-col" style={{ gap: 2 }}><span className="mist-mail-strong" data-unread={!m.read || undefined}>{m.subject}</span><small className="mist-muted">{m.folder === 'sent' ? ui`致 ${m.to.map(to => to.name || to.address).join(interfaceLocale() === 'en-US' ? ', ' : '、')}` : m.from.name || m.from.address}</small></div> },
        { key: 'state', header: '关联', width: '110px', hideOnMobile: true, render: m => m.links.some(link => link.kind === 'customer' && link.id === customer.id) ? <Pill tone="ok">{uiText("已关联")}</Pill> : <Pill tone="warn"><Flag size={12} />{uiText(" 待确认")}</Pill> },
        { key: 'at', header: '时间', width: '96px', render: m => <small className="mist-muted">{when(m.at)}</small> },
      ]} />
  </Card>;
}
