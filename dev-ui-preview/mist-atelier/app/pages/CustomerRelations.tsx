import { isRecognizedMistInvoice } from '../../../../server/src/shared/mistWorkspacePure';
import { mistInvoiceCustomerId } from '../../../../server/src/shared/mistOpeningBalance';
import { businessInputInstant, businessNow } from '../runtime/businessClock';
import { isCalendarDay, parseStrictBusinessInstant } from '../../../../server/src/shared/mistBusinessClock';
import { interfaceLocale } from '../../../../services/interfaceLanguage';
import { uiText, ui } from '../../../../services/interfaceLanguage';
/** 客户档案补充：跟进记录、商机与邮件（只读汇总）。全部来自公司状态，命令写入服务端。 */
import React from 'react';
import { ArrowRight, CalendarClock, FilePlus2, Flag, Mail, MessageSquarePlus, Pencil, Plus, Receipt, Target, XCircle } from 'lucide-react';
import { Banner, Button, Card, CardHeader, DataTable, Drawer, EmptyState, Facts, Pill, StageProgress, SummaryBar, Timeline, type Tone } from '../../../../components/mist';
import type { MistCustomer, MistState } from '../../../../server/src/shared/mistWorkspace';
import { CRM_COLLECTION_LEVEL_LABEL, CRM_LINK_LABEL, CRM_METHOD_LABEL, CRM_STAGE_LABEL, crmLinkTarget, type CrmFollowUp, type CrmLink, type CrmOpportunity, type CrmStage } from '../../../../server/src/shared/mistCrm';
import { ModuleEditorDialog, type ModuleEditorSpec } from './modules/ModuleWorkbench';
import { emptyOption, field, localNow, text, today } from './modules/fulfillmentKit';
import { useMistWorkspace } from '../runtime/workspace';
import { useOptionalMistSession } from '../runtime/auth';
import { defaultMemberId, memberSelectOptions, workspaceMembers } from '../runtime/members';
import { useNav } from '../nav';
import { fmt } from '../data';
import { CURRENCIES, withCurrent } from '../runtime/tradeOptions';
import { useRevisionLock, validRevision, type RevisionLockSnapshot as LockSnapshot } from './modules/useRevisionLock';
import { isOrderWritableInScope } from './modules/PricingPage';
import { isQuotationWriteOutOfScope } from './modules/QuotationsPage';
import { relationHoldReason } from '../../../../server/src/shared/mistRelationHold';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData, messageTouchesHiddenSide } from './ConfirmationEmailPicker';
import { View } from '../../../../types';

export function quoteOriginStorageKey(userId: string | null | undefined, workspaceId: string | null | undefined): string | null {
  const uid = typeof userId === 'string' ? userId.trim() : '';
  const wid = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  return uid && wid ? `bambook:mist:quote-origin:${uid}:${wid}` : null;
}
const STAGE_TONE: Record<CrmStage, Tone> = { intent: 'neutral', sampling: 'accent', quoting: 'ai', won: 'ok', lost: 'bad' };
const OPEN: CrmStage[] = ['intent', 'sampling', 'quoting'];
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

type CrmScopeFilter = {
  access?: NonNullable<ReturnType<typeof useMistWorkspace>['workspace']>['access'];
  meId: string;
  retainedDevIds?: ReadonlySet<string>;
  retainedQuoteIds?: ReadonlySet<string>;
  retainedOrderIds?: ReadonlySet<string>;
};

function isCrmOpportunityWritable(
  opp: CrmOpportunity,
  access: CrmScopeFilter['access'],
  meId: string,
): boolean {
  if (!Array.isArray(access?.manageableCustomerIds)) return true;
  if (access.manageableCustomerIds.includes(opp.customerId)) return true;
  if (meId && opp.ownerId === meId) return true;
  return Boolean(Object.values(access?.teamViews ?? {}).some(refs => refs?.some(r => r.kind === 'opportunity' && r.id === opp.id)));
}

function isCrmDevWritable(
  dev: MistState['devs'][number],
  state: MistState,
  access: CrmScopeFilter['access'],
  meId: string,
): boolean {
  if (!Array.isArray(access?.manageableCustomerIds)) return true;
  if (dev.customerId && access.manageableCustomerIds.includes(dev.customerId)) return true;
  if (meId && dev.ownerId === meId) return true;
  const inTeamViews = (k: string, recId?: string) =>
    Boolean(recId && Object.values(access?.teamViews ?? {}).some(refs => refs?.some(r => r.kind === k && r.id === recId)));
  if (inTeamViews('development', dev.id)) return true;
  return (state.crm?.opportunities ?? []).some(
    o => isCrmOpportunityWritable(o, access, meId) && (o.devIds ?? []).includes(dev.id),
  );
}

function linkOptions(state: MistState, customerId: string, withOpportunity = true, scope?: CrmScopeFilter) {
  const access = scope?.access;
  const meId = scope?.meId || '';
  const restricted = Array.isArray(access?.manageableCustomerIds);
  const invoiceWritable = (inv: MistState['invoices'][number]): boolean => {
    if (!restricted) return true;
    if (inv.orderId) return isOrderWritableInScope(state.orders.find(o => o.id === inv.orderId), state, access, meId);
    if (inv.devId) {
      const dev = state.devs.find(d => d.id === inv.devId);
      return Boolean(dev && isCrmDevWritable(dev, state, access, meId));
    }
    if (inv.sampleRequestId) {
      const sr = (state.sampleRequests ?? []).find(s => s.id === inv.sampleRequestId);
      return Boolean(sr && (access!.manageableCustomerIds!.includes(sr.customerId) || (meId && sr.requesterId === meId) || (sr.orderId && isOrderWritableInScope(state.orders.find(o => o.id === sr.orderId), state, access, meId))));
    }
    return access!.manageableCustomerIds!.includes(customerId);
  };
  return [
    ...(withOpportunity ? state.crm.opportunities.filter(row => row.customerId === customerId && (!restricted || isCrmOpportunityWritable(row, access, meId))).map(row => ({ value: `opportunity:${row.id}`, label: ui`商机 · ${row.title}`, preserveLabel: true })) : []),
    ...state.devs.filter(row => row.customerId === customerId && (!restricted || scope?.retainedDevIds?.has(row.id) || isCrmDevWritable(row, state, access, meId))).map(row => ({ value: `development:${row.id}`, label: ui`开发案 · ${row.code} ${row.name}`, preserveLabel: true })),
    ...state.market.quotations.filter(row => row.customerId === customerId && (!restricted || scope?.retainedQuoteIds?.has(row.id) || !isQuotationWriteOutOfScope(row, state, access, meId))).map(row => ({ value: `quotation:${row.id}`, label: ui`报价 · ${row.code}`, preserveLabel: true })),
    ...state.orders.filter(row => row.customerId === customerId && (!restricted || scope?.retainedOrderIds?.has(row.id) || isOrderWritableInScope(row, state, access, meId))).map(row => ({ value: `order:${row.id}`, label: ui`订单 · ${row.code}`, preserveLabel: true })),
    // Receivables of this customer (order, development fee, sample fee and opening balance), so collection calls can be recorded here too.
    ...state.invoices.filter(row => isRecognizedMistInvoice(row) && row.open > 0 && mistInvoiceCustomerId(state, row) === customerId && invoiceWritable(row)).map(row => ({ value: `invoice:${row.id}`, label: ui`应收 · ${row.code} · ${row.open} ${row.currency}`, preserveLabel: true })),
  ];
}

export function FollowUpPanel({ customer, state, can, canCollaborate, compact, openSignal, onOpenSignalConsumed }: { customer: MistCustomer; state: MistState; can: boolean; canCollaborate?: boolean; compact?: boolean; openSignal?: number; onOpenSignalConsumed?: () => void }) {
  const work = useMistWorkspace(), { go } = useNav(), session = useOptionalMistSession();
  const [dialog, setDialog] = React.useState<ModuleEditorSpec | null>(null);
  const lastSignal = React.useRef(0);
  const scopeKey = `${session?.sessionKey ?? session?.user?.id ?? ''}\0${work.workspace?.id ?? ''}\0${customer.id}`;
  const renderedRevision = validRevision(work.workspace?.revision);
  const access = work.workspace?.access;
  const meId = session?.user?.id || '';
  const canCollabRecordFollowUp = React.useMemo(() => {
    if (can) return true;
    if (!canCollaborate) return false;
    if (!Array.isArray(access?.manageableCustomerIds)) return true;
    if (access.manageableCustomerIds.includes(customer.id)) return true;
    if ((state.crm?.opportunities ?? []).some(o => o.customerId === customer.id && isCrmOpportunityWritable(o, access, meId))) return true;
    if ((state.orders ?? []).some(o => o.customerId === customer.id && (!o.governance || o.governance.status === 'approved') && isOrderWritableInScope(o, state, access, meId))) return true;
    if ((state.market?.quotations ?? []).some(q => q.customerId === customer.id && q.approval?.status === 'approved' && !isQuotationWriteOutOfScope(q, state, access, meId))) return true;
    return false;
  }, [can, canCollaborate, access, customer.id, state, meId]);
  const liveWorkRef = React.useRef(work);
  const canRef = React.useRef(canCollabRecordFollowUp);
  const canVoidMetaRef = React.useRef({ can, canCollabRecordFollowUp, meId, state, access });
  React.useLayoutEffect(() => {
    liveWorkRef.current = work;
    canRef.current = canCollabRecordFollowUp;
    canVoidMetaRef.current = { can, canCollabRecordFollowUp, meId, state, access };
  }, [work, canCollabRecordFollowUp, can, meId, state, access]);
  const lock = useRevisionLock(scopeKey, renderedRevision, () => { setDialog(null); }, () => {
    const g = validRevision(liveWorkRef.current.getLiveRevision?.());
    const p = validRevision(liveWorkRef.current.workspace?.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  });
  const runWithLock = async (command: Parameters<typeof work.run>[0], snap: LockSnapshot) => {
    if (!lock.isCurrent(snap.scope, snap.epoch)) throw new Error('当前上下文已切换，请重新操作');
    if (!canRef.current) throw new Error('当前账号没有客户关系写权限');
    const runFn = liveWorkRef.current.run;
    try {
      const receipt = snap.expectedRevision !== undefined
        ? await runFn(command, { expectedRevision: snap.expectedRevision })
        : await runFn(command);
      if (!lock.isCurrent(snap.scope, snap.epoch)) return undefined;
      lock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
      return receipt;
    } catch (err) {
      lock.refreshOnConflict(snap, err);
      throw err;
    }
  };
  const rows = state.crm.followUps.filter(row => row.customerId === customer.id);
  const customerArchived = (state.market?.relations || []).some(r => r.customerId === customer.id && r.status === 'archived');
  const archivedFollowUpHint = '客户已停用，请先恢复客户档案';
  const isLiveCustomerArchived = () => ((liveWorkRef.current.state ?? state).market?.relations || []).some(r => r.customerId === customer.id && r.status === 'archived');
  const canVoidRowLive = (row: CrmFollowUp) => {
    const m = canVoidMetaRef.current;
    return m.can || Boolean(m.canCollabRecordFollowUp && m.meId && (row as { actorId?: string }).actorId === m.meId);
  };
  const voidSpec = (row: CrmFollowUp, snap: LockSnapshot): ModuleEditorSpec => ({ title: '作废跟进记录', submitLabel: '作废此条', submitVariant: 'danger', fields: [field('reason', '作废原因', 'textarea')], initialValues: { reason: '' }, submit: v => {
    if (!canVoidRowLive(row)) throw new Error('当前账号无权作废该条跟进记录');
    return runWithLock({ type: 'crm.followUp.void', payload: { id: row.id, reason: text(v, 'reason') } }, snap);
  } });
  const nextOpen = rows.filter(row => !row.voided).map(row => state.tasks.find(task => task.id === row.nextTaskId)).filter(task => task && !task.done).sort((a, b) => a!.due.localeCompare(b!.due))[0];
  const buildFollowUpLinkOptions = () => {
    const m = canVoidMetaRef.current;
    const liveState = liveWorkRef.current.state ?? m.state;
    const liveTokens = collectHiddenTextTokens(liveState, { canReadCustomers: true, canReadSuppliers: !session || session.hasPermission('suppliers:read') });
    const maskLabel = (label: string) => (liveTokens.length ? replaceHiddenCounterpartyNames(label, liveTokens, uiText('已隐藏')) : label);
    return [
      { value: '', label: '不关联' },
      ...linkOptions(liveState, customer.id, true, { access: liveWorkRef.current.workspace?.access ?? m.access, meId: m.meId })
        .map(opt => ({ ...opt, label: maskLabel(opt.label) })),
    ];
  };
  const spec = (snap: LockSnapshot): ModuleEditorSpec => ({ title: '记录跟进', submitLabel: '保存跟进', description: customer.name, preserveDescription: true,
    fields: [field('method', '方式', 'select', true, Object.entries(CRM_METHOD_LABEL).map(([value, label]) => ({ value, label }))), field('at', '实际时间', 'datetime-local'), field('content', '跟进内容', 'textarea'), { ...field('nextDate', '下次跟进日', 'date', false), hint: '留空表示暂不安排' }, { ...field('link', '关联对象', 'select', false, buildFollowUpLinkOptions()), optionsOf: () => buildFollowUpLinkOptions() }],
    initialValues: { method: 'call', at: localNow(), content: '', nextDate: '', link: '' },
    submit: v => {
      if (isLiveCustomerArchived()) throw new Error(uiText(archivedFollowUpHint));
      const atIso = businessInputInstant(text(v, 'at'));
      const atMs = parseStrictBusinessInstant(atIso);
      if (atMs === null) throw new Error(uiText('跟进时间格式无效'));
      if (atMs > businessNow().getTime() + 60000) throw new Error(uiText('跟进时间须为已发生的实际时间'));
      const nextDateVal = text(v, 'nextDate');
      if (nextDateVal) {
        if (!isCalendarDay(nextDateVal)) throw new Error(uiText('下次跟进日格式无效'));
        if (nextDateVal < today()) throw new Error(uiText('下次跟进日不能早于今天'));
      }
      return runWithLock({ type: 'crm.followUp.save', payload: { customerId: customer.id, method: text(v, 'method') as CrmFollowUp['method'], content: text(v, 'content'), at: atIso, nextDate: nextDateVal, link: parseLink(text(v, 'link')) } }, snap);
    } });
  const workBusy = work.saving || !!work.pending || !!work.pendingCreate;
  React.useEffect(() => { if (!canCollabRecordFollowUp && !workBusy) setDialog(null); }, [canCollabRecordFollowUp, workBusy]);
  React.useEffect(() => {
    if (customerArchived && !workBusy && dialog?.title === '记录跟进') setDialog(null);
  }, [customerArchived, workBusy, dialog]);
  React.useEffect(() => {
    if (openSignal && openSignal !== lastSignal.current) {
      lastSignal.current = openSignal;
      if (canCollabRecordFollowUp && !workBusy && !customerArchived) setDialog(spec(lock.capture()));
      onOpenSignalConsumed?.();
    }
  }, [openSignal, canCollabRecordFollowUp, workBusy, customerArchived]);
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const hiddenFollowUpNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers: true, canReadSuppliers }),
    [state, canReadSuppliers],
  );
  const maskFollowUpText = (raw?: string | null) => {
    if (!raw) return '';
    return hiddenFollowUpNames.length ? replaceHiddenCounterpartyNames(raw, hiddenFollowUpNames, uiText('已隐藏')) : raw;
  };
  const shown = compact ? rows.slice(0, 4) : rows;
  const target = (row: CrmFollowUp) => row.link ? crmLinkTarget(state, customer.id, row.link) : null;
  const canVoidRow = (row: CrmFollowUp) => can || Boolean(canCollabRecordFollowUp && meId && (row as { actorId?: string }).actorId === meId);
  return <Card>
    <CardHeader title={uiText("跟进记录")} sub={uiText(nextOpen ? `下次跟进 ${nextOpen.due}` : rows.length ? '没有待跟进安排' : undefined)} tools={canCollabRecordFollowUp ? <Button size="sm" icon={MessageSquarePlus} disabled={workBusy || customerArchived} title={customerArchived ? uiText(archivedFollowUpHint) : undefined} onClick={() => setDialog(spec(lock.capture()))}>{uiText("记录跟进")}</Button> : undefined} />
    {shown.length ? <Timeline events={shown.map(row => { const t = target(row); return { avatar: row.actor?.trim() || undefined, who: `${row.actor} · ${uiText(CRM_METHOD_LABEL[row.method])}`, when: when(row.at), text: <span className="mist-col" style={{ gap: 4 }}><span style={{ whiteSpace: 'pre-wrap', ...(row.voided ? { textDecoration: 'line-through' } : {}) }}>{maskFollowUpText(row.content)}</span>{row.voided ? <span className="mist-note">{uiText('已作废：')}{maskFollowUpText(row.voided.reason)}</span> : canVoidRow(row) && <span><Button size="sm" variant="quiet" disabled={workBusy} onClick={() => setDialog(voidSpec(row, lock.capture()))}>{uiText('作废此条')}</Button></span>}{(t || row.nextDate || row.collection) && <span className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}>{t && row.link && <Pill tone="accent">{uiText(CRM_LINK_LABEL[row.link.kind])} · {maskFollowUpText(t.label)}</Pill>}{row.collection && <Pill tone={row.collection.level === 3 ? 'bad' : 'warn'}>{uiText(CRM_COLLECTION_LEVEL_LABEL[row.collection.level])}{row.collection.promisedDate ? (row.collection.promisedAmount?.trim() ? uiText(` · 承诺 ${row.collection.promisedDate} 付 ${row.collection.promisedAmount.trim()} ${row.collection.currency}`) : ` · ${ui`承诺 ${row.collection.promisedDate}`}`) : ''}</Pill>}{row.nextDate && <Pill tone={state.tasks.find(task => task.id === row.nextTaskId)?.done ? 'ok' : 'warn'}><CalendarClock size={12} />{uiText(" 下次 ")}{row.nextDate}</Pill>}</span>}</span> }; })} />
      : <EmptyState compact icon={MessageSquarePlus} title={uiText("还没有跟进记录")} />}
    {compact && rows.length > shown.length && <div style={{ padding: '0 20px 16px' }}><Button variant="quiet" size="sm" onClick={() => go('crm', customer.id, { customerId: customer.id, section: 'followups' })}>{uiText("查看全部 ")}{rows.length}{uiText(" 条")}</Button></div>}
    <ModuleEditorDialog spec={dialog} onClose={() => setDialog(null)} />
  </Card>;
}

export function OpportunityPanel({ customer, state, can, canCollaborate }: { customer: MistCustomer; state: MistState; can: boolean; canCollaborate?: boolean }) {
  const work = useMistWorkspace(), { saving, pending, pendingCreate, workspace } = work, { go } = useNav(), session = useOptionalMistSession();
  const workBusy = saving || !!pending || !!pendingCreate;
  const canChangeOwner = !!session?.localMode || !!session?.hasPermission('relations:admin');
  const members = workspaceMembers(workspace, state, session?.user);
  const [dialog, setDialog] = React.useState<ModuleEditorSpec | null>(null), [picked, setPicked] = React.useState<string | null>(null);
  type OppDialogKind = 'create' | 'edit' | 'reopen' | 'stage-won' | 'stage-advance' | 'stage-lost' | null;
  const [dialogKind, setDialogKind] = React.useState<OppDialogKind>(null);
  const openOppDialog = (specValue: ModuleEditorSpec, kind: Exclude<OppDialogKind, null>) => { setDialog(specValue); setDialogKind(kind); };
  const closeOppDialog = () => { setDialog(null); setDialogKind(null); };
  const scopeKey = `${session?.sessionKey ?? session?.user?.id ?? ''}\0${workspace?.id ?? ''}\0${customer.id}`;
  const renderedRevision = validRevision(workspace?.revision);
  const access = workspace?.access;
  const meId = session?.user?.id || '';
  const canCreateOpp = React.useMemo(() => {
    if (can) return true;
    if (!canCollaborate) return false;
    if (!Array.isArray(access?.manageableCustomerIds)) return true;
    if (access.manageableCustomerIds.includes(customer.id)) return true;
    if ((state.crm?.opportunities ?? []).some(o => o.customerId === customer.id && isCrmOpportunityWritable(o, access, meId))) return true;
    if ((state.orders ?? []).some(o => o.customerId === customer.id && (!o.governance || o.governance.status === 'approved') && isOrderWritableInScope(o, state, access, meId))) return true;
    if ((state.market?.quotations ?? []).some(q => q.customerId === customer.id && q.approval?.status === 'approved' && !isQuotationWriteOutOfScope(q, state, access, meId))) return true;
    return false;
  }, [can, canCollaborate, access, customer.id, state, meId]);
  const canWriteAnyOpp = canCreateOpp || Boolean(canCollaborate && (state.crm?.opportunities ?? []).some(o => o.customerId === customer.id && isCrmOpportunityWritable(o, access, meId)));
  const liveWorkRef = React.useRef(work);
  const canRef = React.useRef(canWriteAnyOpp);
  const canChangeOwnerRef = React.useRef(canChangeOwner);
  const liveSessionRef = React.useRef(session);
  const liveMembersRef = React.useRef(members);
  React.useLayoutEffect(() => { liveWorkRef.current = work; canRef.current = canWriteAnyOpp; canChangeOwnerRef.current = canChangeOwner; liveSessionRef.current = session; liveMembersRef.current = members; }, [work, canWriteAnyOpp, canChangeOwner, session, members]);
  const lock = useRevisionLock(scopeKey, renderedRevision, () => { closeOppDialog(); setPicked(null); }, () => {
    const g = validRevision(liveWorkRef.current.getLiveRevision?.());
    const p = validRevision(liveWorkRef.current.workspace?.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  });
  const runWithLock = async (command: Parameters<typeof work.run>[0], snap: LockSnapshot) => {
    if (!lock.isCurrent(snap.scope, snap.epoch)) throw new Error('当前上下文已切换，请重新操作');
    if (!canRef.current) throw new Error('当前账号没有客户关系写权限');
    const runFn = liveWorkRef.current.run;
    try {
      const receipt = snap.expectedRevision !== undefined
        ? await runFn(command, { expectedRevision: snap.expectedRevision })
        : await runFn(command);
      if (!lock.isCurrent(snap.scope, snap.epoch)) return undefined;
      lock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
      return receipt;
    } catch (err) {
      lock.refreshOnConflict(snap, err);
      throw err;
    }
  };
  React.useEffect(() => { if (!canWriteAnyOpp && !workBusy) closeOppDialog(); }, [canWriteAnyOpp, workBusy]);
  const rows = state.crm.opportunities.filter(row => row.customerId === customer.id).sort((a, b) => Number(OPEN.includes(b.stage)) - Number(OPEN.includes(a.stage)) || a.expectedDate.localeCompare(b.expectedDate));
  const customerArchived = (state.market?.relations || []).some(r => r.customerId === customer.id && r.status === 'archived');
  const archivedHint = '客户已停用，请先恢复客户档案';
  const customerHold = relationHoldReason(state, { customerId: customer.id });
  const isLiveCustomerArchived = () => ((liveWorkRef.current.state ?? state).market?.relations || []).some(r => r.customerId === customer.id && r.status === 'archived');
  const liveCustomerHold = () => relationHoldReason(liveWorkRef.current.state ?? state, { customerId: customer.id });
  React.useEffect(() => {
    if (workBusy || !dialog || !dialogKind) return;
    if (customerArchived && dialogKind !== 'stage-lost') {
      closeOppDialog();
      return;
    }
    if (customerHold && (dialogKind === 'reopen' || dialogKind === 'stage-won')) {
      closeOppDialog();
    }
  }, [customerArchived, customerHold, workBusy, dialog, dialogKind]);
  const selected = rows.find(row => row.id === picked);
  const canWriteSelectedOpp = Boolean(selected && (can || (canCollaborate && isCrmOpportunityWritable(selected, access, meId))));
  const totals = openOpportunityTotals(rows);
  const invalidOpen = invalidOpenOpportunities(rows);
  const canReadLinkKind = (kind: 'development' | 'quotation' | 'order', s = session) => !s || s.hasPermission(kind === 'development' ? 'products:read' : kind === 'quotation' ? 'quotations:read' : 'orders:read');
  const pickOptions = (kind: 'development' | 'quotation' | 'order', row?: CrmOpportunity) => [
    emptyOption,
    ...(canReadLinkKind(kind)
      ? linkOptions(state, customer.id, false, {
          access,
          meId,
          retainedDevIds: row ? new Set(row.devIds) : undefined,
          retainedQuoteIds: row ? new Set(row.quotationIds) : undefined,
          retainedOrderIds: row ? new Set(row.orderIds) : undefined,
        })
          .filter(option => option.value.startsWith(kind + ':'))
          .map(option => ({ value: option.value.split(':').slice(1).join(':'), label: option.label }))
      : []),
  ];
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const hiddenOppNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers: true, canReadSuppliers }),
    [state, canReadSuppliers],
  );
  const maskOppText = React.useCallback((raw?: string | null) => {
    if (!raw) return '';
    return hiddenOppNames.length ? replaceHiddenCounterpartyNames(raw, hiddenOppNames, uiText('已隐藏')) : raw;
  }, [hiddenOppNames]);
  const hasHiddenOppText = (raw?: string | null) => Boolean(raw && maskOppText(raw) !== raw);
  const editSpec = (row: CrmOpportunity | undefined, snap: LockSnapshot): ModuleEditorSpec => {
    const visibleDevIds = new Set(pickOptions('development', row).map(o => o.value).filter(Boolean));
    const visibleQuoteIds = new Set(pickOptions('quotation', row).map(o => o.value).filter(Boolean));
    const visibleOrderIds = new Set(pickOptions('order', row).map(o => o.value).filter(Boolean));
    const buildOwnerOptions = () => memberSelectOptions(liveMembersRef.current, { current: row ? { id: row.ownerId, name: row.owner } : undefined });
    const titleHidden = Boolean(row && hasHiddenOppText(row.title));
    const noteHidden = Boolean(row && hasHiddenOppText(row.note));
    return { title: row ? '编辑商机' : '新建商机', submitLabel: row ? '保存商机' : '建立商机', description: customer.name, preserveDescription: true,
    fields: [{ ...field('title', '商机名称'), ...(titleHidden ? { required: false, readonly: true, hint: '含保密信息，当前不可改写' } : {}) }, field('domain', '业务板块', 'select', true, [{ value: 'garment', label: '成衣' }, { value: 'fabric', label: '面料' }]), { ...field('amount', '预计金额'), hint: '最多两位小数' }, { ...field('currency', '币种', 'choice', true, withCurrent(CURRENCIES, customer.currency)), strict: true }, field('expectedDate', '预计成交日', 'date'), { ...field('ownerId', '负责人', 'select', true, buildOwnerOptions()), optionsOf: () => buildOwnerOptions(), readonly: !canChangeOwner },
      // mar21：一个商机可关联多轮开发、报价与多张订单，逐项勾选。
      ...(['development', 'quotation', 'order'] as const).flatMap(kind => pickOptions(kind, row).filter(o => o.value).map(o => ({ ...field(`${kind}:${o.value}`, maskOppText(o.label), 'checkbox', false) }))), { ...field('note', '说明', 'textarea', false), ...(noteHidden ? { readonly: true, hint: '含保密信息，当前不可改写' } : {}) }],
    initialValues: { title: titleHidden ? '' : (row?.title || ''), domain: row?.domain || 'garment', amount: row?.amount || '', currency: row?.currency || customer.currency, expectedDate: row?.expectedDate || '', ownerId: row?.ownerId || (members.some(m => m.id === customer.ownerId) ? customer.ownerId : defaultMemberId(members, session?.user?.id)), ...Object.fromEntries([...(row?.devIds || []).filter(id => visibleDevIds.has(id)).map(id => `development:${id}`), ...(row?.quotationIds || []).filter(id => visibleQuoteIds.has(id)).map(id => `quotation:${id}`), ...(row?.orderIds || []).filter(id => visibleOrderIds.has(id)).map(id => `order:${id}`)].map(k => [k, true])), orderId: row?.orderIds.find(id => visibleOrderIds.has(id)) || '', note: noteHidden ? '' : (row?.note || '') },
    submit: async v => { if (isLiveCustomerArchived()) throw new Error(uiText(archivedHint)); const amount = text(v, 'amount'); if (parseMinorUnits(amount) === null) throw new Error(uiText('预计金额须为最多两位小数的非负数')); const expectedDateVal = text(v, 'expectedDate'); if (!isCalendarDay(expectedDateVal)) throw new Error(uiText('预计成交日格式无效')); const liveSess = liveSessionRef.current; const liveMembers = liveMembersRef.current; const pickedIds = (kind: string) => Object.keys(v).filter(k => k.startsWith(kind + ':') && v[k] === true).map(k => k.slice(kind.length + 1)); const defaultOwnerId = row?.ownerId || (liveMembers.some(m => m.id === customer.ownerId) ? customer.ownerId : defaultMemberId(liveMembers, liveSess?.user?.id)); const nextTitle = titleHidden && row ? row.title : text(v, 'title'); const nextNote = noteHidden && row ? row.note : text(v, 'note'); const receipt = await runWithLock({ type: 'crm.opportunity.save', payload: { ...(row ? { id: row.id } : {}), input: { customerId: customer.id, title: nextTitle, domain: text(v, 'domain') as CrmOpportunity['domain'], amount, currency: text(v, 'currency'), expectedDate: expectedDateVal, ownerId: canChangeOwnerRef.current ? text(v, 'ownerId') : defaultOwnerId, note: nextNote, ...(canReadLinkKind('development', liveSess) ? { devIds: pickedIds('development') } : !row ? { devIds: [] } : {}), ...(canReadLinkKind('quotation', liveSess) ? { quotationIds: pickedIds('quotation') } : !row ? { quotationIds: [] } : {}), ...(canReadLinkKind('order', liveSess) ? { orderIds: pickedIds('order') } : !row ? { orderIds: [] } : {}) } } }, snap); if (!lock.isCurrent(snap.scope, snap.epoch)) return; const id = (receipt as { result?: { id?: unknown } } | undefined)?.result?.id; if (typeof id === 'string') setPicked(id); } };
  };
  const reopenSpec = (row: CrmOpportunity, snap: LockSnapshot): ModuleEditorSpec => ({ title: ui`重新打开 ${maskOppText(row.title)}`, preserveTitle: true, submitLabel: '重新打开', fields: [field('stage', '重开阶段', 'select', true, (['intent', 'sampling', 'quoting'] as const).map(value => ({ value, label: CRM_STAGE_LABEL[value] }))), field('note', '重开原因', 'textarea')], initialValues: { stage: 'quoting', note: '' },
    submit: v => {
      if (isLiveCustomerArchived()) throw new Error(uiText(archivedHint));
      const hold = liveCustomerHold();
      if (hold) throw new Error(uiText(hold));
      return runWithLock({ type: 'crm.opportunity.reopen', payload: { id: row.id, stage: text(v, 'stage') as 'intent' | 'sampling' | 'quoting', note: text(v, 'note') } }, snap);
    } });
  const stageSpec = (row: CrmOpportunity, stage: CrmStage, snap: LockSnapshot): ModuleEditorSpec => ({ title: `${maskOppText(row.title)} · ${stage === 'lost' ? uiText('标记流失') : ui`推进到${uiText(CRM_STAGE_LABEL[stage])}`}`, preserveTitle: true, submitLabel: stage === 'lost' ? '确认流失' : '确认推进', description: stage === 'won' ? '已关联实际订单，确认后商机结束。' : stage === 'lost' ? '流失后商机结束，原因会保留在阶段记录中。' : '阶段变更会留下记录。',
    fields: [{ ...field('note', stage === 'lost' ? '流失原因' : '说明', 'textarea', stage === 'lost' || (stage === 'quoting' && !row.quotationIds.length)), ...(stage === 'quoting' && !row.quotationIds.length ? { hint: '未关联报价时须说明报价依据' } : {}) }], initialValues: { note: '' },
    submit: v => {
      if (stage !== 'lost') {
        if (isLiveCustomerArchived()) throw new Error(uiText(archivedHint));
        if (stage === 'won') {
          const hold = liveCustomerHold();
          if (hold) throw new Error(uiText(hold));
          const liveState = liveWorkRef.current.state ?? state;
          const liveAccess = liveWorkRef.current.workspace?.access;
          const liveOrdersHidden = Boolean(liveAccess?.hidden?.some(h => h.key === 'orders'));
          const liveRow = liveState.crm.opportunities.find(item => item.id === row.id) ?? row;
          if (!liveRow.orderIds.length) throw new Error(uiText('请先关联实际订单，再标记为已下单'));
          // 仅当关联订单全部在本地可见（未隐藏且未被行级裁剪）时做本地已批准预检；存在未投影订单时交由服务端权威校验，不误拦。
          const allLinkedOrdersVisible = canReadLinkKind('order', liveSessionRef.current)
            && !liveOrdersHidden
            && liveRow.orderIds.every(orderId => liveState.orders.some(o => o.id === orderId));
          if (allLinkedOrdersVisible) {
            const hasApprovedOrder = liveRow.orderIds.some(orderId => {
              const order = liveState.orders.find(o => o.id === orderId && o.customerId === liveRow.customerId);
              return Boolean(order && (!order.governance || order.governance.status === 'approved') && order.governance?.cancellation?.status !== 'pending' && order.state !== '已取消' && order.state !== '已作废');
            });
            if (!hasApprovedOrder) throw new Error(uiText('关联订单须存在至少一笔有效且已批准的订单，才能标记为已下单'));
          }
        }
      }
      return runWithLock({ type: 'crm.opportunity.stage', payload: { id: row.id, stage, note: text(v, 'note') } }, snap);
    } });
  const next = (row: CrmOpportunity): CrmStage | null => row.stage === 'intent' ? 'sampling' : row.stage === 'sampling' ? 'quoting' : row.stage === 'quoting' ? 'won' : null;
  const canOpenView = (view: string) => !session?.canAccessView || session.canAccessView(view.split('/')[0] as View);
  const canDev = session ? session.hasPermission('products:write') && canOpenView(View.Development) : true;
  const canQuote = session ? session.hasPermission('quotations:write') && canOpenView(View.Quotations) : true;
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
    <CardHeader title={uiText("商机")} sub={uiText(rows.length ? `${rows.filter(row => OPEN.includes(row.stage)).length} 个进行中` : undefined)} tools={canCreateOpp ? <Button size="sm" icon={Plus} disabled={workBusy || customerArchived} title={customerArchived ? uiText(archivedHint) : undefined} onClick={() => openOppDialog(editSpec(undefined, lock.capture()), 'create')}>{uiText("新建商机")}</Button> : undefined} />
    {totals.length > 0 && <div style={{ padding: '0 20px 12px' }}><SummaryBar items={totals.map(t => ({ label: ui`进行中 · ${t.currency}`, value: Number.isFinite(t.amount) ? fmt(t.amount, 2) : '—', unit: t.currency, hint: ui`${t.count} 个商机` }))} /></div>}
    {invalidOpen.length > 0 && <div style={{ padding: '0 20px 12px' }}><Banner variant="status" tone="warn" title={ui`${invalidOpen.length} 个进行中商机金额格式无效，未计入合计`} preserveTitle preserveText>{invalidOpen.map(row => maskOppText(row.title)).join(interfaceLocale() === 'en-US' ? ', ' : '、')}</Banner></div>}
    <DataTable ariaLabel={uiText("客户商机")} rows={rows} rowKey={row => row.id} selectedKey={selected?.id} onRowClick={row => setPicked(row.id)} density="comfy"
      empty={<EmptyState compact icon={Target} title={uiText("还没有商机")} />}
      columns={[
        { key: 'title', header: '商机', width: 'minmax(180px,2fr)', render: row => <div className="mist-col" style={{ gap: 2 }}><b className="mist-cell-strong">{maskOppText(row.title)}</b><small className="mist-muted">{uiText(row.domain === 'fabric' ? '面料' : '成衣')} · {row.owner}</small></div> },
        { key: 'stage', header: '阶段', width: '130px', render: row => <div className="mist-col" style={{ gap: 6 }}>{row.stage !== 'lost' && <StageProgress total={4} current={Math.min(3, OPEN.indexOf(row.stage) + (row.stage === 'won' ? 4 : 0))} />}<Pill tone={STAGE_TONE[row.stage]}>{uiText(CRM_STAGE_LABEL[row.stage])}</Pill></div> },
        { key: 'amount', header: '预计金额', width: '130px', align: 'right', render: row => { const minor = parseMinorUnits(row.amount); const formatted = minor !== null ? formatMinorUnits(minor) : null; return <b className="mist-num">{formatted ?? '—'} <span className="mist-muted">{row.currency}</span></b>; } },
        { key: 'date', header: '预计成交', width: '96px', hideOnMobile: true, render: row => row.expectedDate },
      ]} />
    <Drawer open={!!selected} onClose={() => setPicked(null)} title={selected ? maskOppText(selected.title) : uiText('商机')} preserveTitle sub={selected ? `${customer.name} · ${uiText(CRM_STAGE_LABEL[selected.stage])}` : undefined} preserveSub size="lg">
      {selected && <OpportunityDetail row={selected} state={state} customer={customer} can={canWriteSelectedOpp} canDev={canDev} canQuote={canQuote} busy={workBusy} customerArchived={customerArchived} customerHold={customerHold} next={next(selected)} maskText={maskOppText}
        onEdit={() => openOppDialog(editSpec(selected, lock.capture()), 'edit')} onStage={stage => openOppDialog(stageSpec(selected, stage, lock.capture()), stage === 'lost' ? 'stage-lost' : stage === 'won' ? 'stage-won' : 'stage-advance')} onReopen={() => openOppDialog(reopenSpec(selected, lock.capture()), 'reopen')}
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
    <ModuleEditorDialog spec={dialog} onClose={closeOppDialog} />
  </Card>;
}

function OpportunityDetail({ row, state, customer, can, canDev, canQuote, busy, customerArchived, customerHold, next, maskText, onEdit, onStage, onReopen, onDevelop, onQuote, onOpen }: { row: CrmOpportunity; state: MistState; customer: MistCustomer; can: boolean; canDev: boolean; canQuote: boolean; busy: boolean; customerArchived?: boolean; customerHold?: string; next: CrmStage | null; maskText: (raw?: string | null) => string; onEdit: () => void; onStage: (stage: CrmStage) => void; onReopen: () => void; onDevelop: () => void; onQuote: () => void; onOpen: (view: string, id: string) => void }) {
  const session = useOptionalMistSession();
  const canOpenView = (view: string) => !session?.canAccessView || session.canAccessView(view.split('/')[0] as View);
  const open = OPEN.includes(row.stage);
  const archivedHint = '客户已停用，请先恢复客户档案';
  const tradeBlockedReason = customerArchived ? archivedHint : customerHold || '';
  const links: CrmLink[] = [...row.devIds.map(id => ({ kind: 'development' as const, id })), ...row.quotationIds.map(id => ({ kind: 'quotation' as const, id })), ...row.orderIds.map(id => ({ kind: 'order' as const, id }))];
  const wonReason = next === 'won' && !row.orderIds.length ? '请先在编辑中关联实际订单' : '';
  const advanceBlockedReason = customerArchived
    ? archivedHint
    : next === 'won' && customerHold
      ? customerHold
      : wonReason;
  return <div className="mist-col" style={{ gap: 16 }}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={STAGE_TONE[row.stage]}>{uiText(CRM_STAGE_LABEL[row.stage])}</Pill><Pill>{uiText(row.domain === 'fabric' ? '面料业务' : '成衣业务')}</Pill></div>
    {!open && <Banner variant="status" tone={row.stage === 'won' ? 'ok' : 'neutral'} title={uiText(row.stage === 'won' ? '已下单 · 商机结束' : '已流失 · 商机结束')} preserveText>{row.stage === 'lost' ? `${uiText('流失原因')}${interfaceLocale() === 'en-US' ? ': ' : '：'}${maskText(row.lossReason)}` : uiText('后续请在关联订单中跟进。')}</Banner>}
    {can && !open && <div className="mist-row"><Button disabled={busy || !!tradeBlockedReason} title={tradeBlockedReason ? uiText(tradeBlockedReason) : undefined} onClick={onReopen}>{uiText('重新打开')}</Button></div>}
    {can && open && <div className="mist-col" style={{ gap: 6 }}>
      <div className="mist-row mist-module-actions" style={{ flexWrap: 'wrap' }}>
        {next && <Button variant="primary" icon={ArrowRight} disabled={busy || !!advanceBlockedReason} title={uiText(advanceBlockedReason || undefined)} onClick={() => onStage(next)}>{ui`推进到${uiText(CRM_STAGE_LABEL[next])}`}</Button>}
        <Button icon={Pencil} disabled={busy || !!customerArchived} title={customerArchived ? uiText(archivedHint) : undefined} onClick={onEdit}>{uiText("编辑 / 关联")}</Button>
        {canDev && <Button icon={FilePlus2} disabled={busy || !!customerArchived} title={customerArchived ? uiText(archivedHint) : undefined} onClick={onDevelop}>{uiText("发起开发")}</Button>}
        {canQuote && <Button icon={Receipt} disabled={busy || !!tradeBlockedReason} title={tradeBlockedReason ? uiText(tradeBlockedReason) : undefined} onClick={onQuote}>{uiText("发起报价")}</Button>}
        <Button icon={XCircle} disabled={busy} onClick={() => onStage('lost')}>{uiText("标记流失")}</Button>
      </div>
      {wonReason && !customerArchived && !(next === 'won' && customerHold) && <span className="mist-note">{uiText("推进到已下单：")}{uiText(wonReason)}</span>}
    </div>}
    <Facts items={[{ label: '预计金额', value: (() => { const minor = parseMinorUnits(row.amount); const formatted = minor !== null ? formatMinorUnits(minor) : null; return formatted !== null ? `${formatted} ${row.currency}` : '—'; })() }, { label: '预计成交日', value: row.expectedDate }, { label: '负责人', value: row.owner }, { label: '最后更新', value: when(row.updatedAt) }]} />
    {row.note && <p className="mist-sub" style={{ whiteSpace: 'pre-wrap' }}>{maskText(row.note)}</p>}
    <section className="mist-col" style={{ gap: 6 }}>
      <span className="mist-eyebrow">{uiText("关联业务")}</span>
      {links.length ? links.map(link => { const t = crmLinkTarget(state, customer.id, link); return <div key={link.kind + link.id} className="mist-row" style={{ gap: 8 }}><Pill>{uiText(CRM_LINK_LABEL[link.kind])}</Pill>{t ? (canOpenView(t.view) ? <Button variant="quiet" size="sm" onClick={() => onOpen(t.view, t.id)}>{maskText(t.label)}</Button> : <span className="mist-note">{maskText(t.label)}</span>) : <span className="mist-muted">{uiText("对象已不可用")}</span>}</div>; }) : <span className="mist-note">{uiText("尚未关联开发案、报价或订单。")}</span>}
    </section>
    <section className="mist-col" style={{ gap: 6 }}>
      <span className="mist-eyebrow">{uiText("阶段记录")}</span>
      <Timeline events={[...row.history].reverse().map(h => ({ who: h.actor, when: when(h.at), text: `${h.from ? `${uiText(CRM_STAGE_LABEL[h.from])} → ` : ''}${uiText(CRM_STAGE_LABEL[h.to])}${h.note ? ` · ${maskText(h.note)}` : ''}` }))} />
    </section>
  </div>;
}

export function CustomerMailPanel({ customer, state }: { customer: MistCustomer; state: MistState }) {
  const { go } = useNav(), session = useOptionalMistSession(), ws = useMistWorkspace();
  const hiddenSections = new Set((ws?.workspace?.access?.hidden || []).map(h => h.key));
  const canReadEmails = (!session || typeof session.hasPermission !== 'function' || session.hasPermission('emails:read')) && !hiddenSections.has('email');
  const canOpenEmails = canReadEmails && (!session?.canAccessView || session.canAccessView(View.Emails));
  const canReadSuppliers = (!session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read')) && !hiddenSections.has('suppliers');
  const hiddenSide = React.useMemo(
    () => hiddenSideContactData(state, true, canReadSuppliers),
    [state, canReadSuppliers],
  );
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers: true, canReadSuppliers }, hiddenSide.hiddenTerms),
    [state, canReadSuppliers, hiddenSide],
  );
  const maskText = (raw?: string) => (raw && hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames, uiText('已隐藏')) : (raw || ''));
  const emails = canReadEmails
    ? new Set((state.contacts || []).filter(c => c.customerId === customer.id && typeof c.email === 'string' && c.email).map(c => c.email.toLowerCase()))
    : new Set<string>();
  const rows = canReadEmails ? (state.email?.messages || []).filter(m => {
    if (m.folder === 'trash') return false;
    if (messageTouchesHiddenSide(state, m, true, canReadSuppliers, hiddenSide)) return false;
    const links = Array.isArray(m.links) ? m.links : [];
    const fromAddr = typeof m.from?.address === 'string' ? m.from.address.toLowerCase() : '';
    const recipients = Array.isArray(m.to) ? m.to : [];
    return links.some(link => link.kind === 'customer' && link.id === customer.id)
      || (fromAddr !== '' && emails.has(fromAddr))
      || recipients.some(to => typeof to?.address === 'string' && emails.has(to.address.toLowerCase()));
  }).sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))) : [];
  const connected = canReadEmails && (state.email?.accounts || []).length > 0;
  return <Card><CardHeader title={uiText("邮件")} tools={canOpenEmails ? <Button size="sm" variant="quiet" icon={Mail} onClick={() => go('emails')}>{uiText("打开智能邮箱")}</Button> : undefined} />
    {!canReadEmails ? <EmptyState compact icon={Mail} title={uiText('当前账号无权查看往来邮件')} /> : <DataTable ariaLabel={uiText("客户邮件")} rows={rows} rowKey={m => m.id} onRowClick={canOpenEmails ? m => go('emails', m.id) : undefined} density="comfy"
      empty={<EmptyState compact icon={Mail} title={uiText(connected ? '还没有往来邮件' : '未接入任何邮箱')} description={uiText(connected ? '在智能邮箱中把邮件关联到该客户，或为联系人填写邮箱。' : '管理员接入邮箱后，与该客户联系人的往来邮件会出现在这里。')} />}
      columns={[
        { key: 'subject', header: '主题', width: 'minmax(200px,2fr)', render: m => <div className="mist-col" style={{ gap: 2 }}><span className="mist-mail-strong" data-unread={!m.read || undefined}>{maskText(m.subject)}</span><small className="mist-muted">{m.folder === 'sent' ? ui`致 ${(Array.isArray(m.to) ? m.to : []).map(to => maskText(to?.name || to?.address || '')).filter(Boolean).join(interfaceLocale() === 'en-US' ? ', ' : '、')}` : maskText(m.from?.name || m.from?.address || '') || '—'}</small></div> },
        { key: 'state', header: '关联', width: '110px', hideOnMobile: true, render: m => (Array.isArray(m.links) ? m.links : []).some(link => link.kind === 'customer' && link.id === customer.id) ? <Pill tone="ok">{uiText("已关联")}</Pill> : <Pill tone="warn"><Flag size={12} />{uiText(" 待确认")}</Pill> },
        { key: 'at', header: '时间', width: '96px', render: m => <small className="mist-muted">{m.at ? when(m.at) : '—'}</small> },
      ]} />}
  </Card>;
}
