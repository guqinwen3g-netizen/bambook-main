import { uiText, ui } from '../../../../services/interfaceLanguage';
/** 新建订单入口：手工新建、从报价转单、从开发版本转单、从产品档案复购。都进入同一份订单草稿。 */
import React from 'react';
import { ArrowLeft } from 'lucide-react';
import { Banner, Button, Checkbox, Dialog, EmptyState, Field, FormGrid, Mono, SearchField, Select, TextInput, useToast } from '../../../../components/mist';
import type { MistOrder, MistState } from '../../../../server/src/shared/mistWorkspace';
import { quotationConversionBlockerText, quotationConversionBlockers, type MarketProduct, type MarketQuotation, type MarketState } from '../../../../server/src/shared/mistMarket';
import { developmentDomain, developmentInitiator } from '../../../../server/src/shared/mistDevelopmentDomain';
import { orderLineSourceProblem } from '../../../../server/src/shared/mistOrderSource';
import { relationHoldReason } from '../../../../server/src/shared/mistRelationHold';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { quotationPendingLines } from '../../../../server/src/shared/mistQuotationLineConversion';
import { activeCustomers } from '../runtime/activeCustomers';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';
import { useMistWorkspace } from '../runtime/workspace';
import { useOptionalMistSession } from '../runtime/auth';
import { defaultMemberId, memberSelectOptions, workspaceMembers } from '../runtime/members';
import { useNav } from '../nav';
import { formatMoneyCodeAfter } from '../../../../lib/moneyFormat';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { isRevisionConflictError } from './modules/useRevisionLock';
import { isOrderWritableInScope } from './modules/PricingPage';
import { isQuotationWriteOutOfScope } from './modules/QuotationsPage';

const ROW: React.CSSProperties = { flexDirection: 'row', alignItems: 'center', gap: 12, width: '100%' };
type Kind = 'manual' | 'quotation' | 'version' | 'product';
type Domain = MistOrder['type'];

type QuoteSourceState = { market?: MarketState; devs: Array<{ id: string; values: unknown }> } | null;
/** BB-QUO-5 报价中尚未处理、且板块与订单类型一致的条目。 */
export function convertibleQuoteLines(state: QuoteSourceState, quote: MarketQuotation, type: Domain) {
  const market = state?.market; if (!market) return [];
  return quotationPendingLines(quote).filter(line => {
    const product = line.productId ? market.products.find(row => row.id === line.productId) : undefined;
    const dev = line.sourceDevId ? state!.devs.find(row => row.id === line.sourceDevId) : undefined;
    const family = product?.category || (dev ? (developmentDomain(dev.values as never) === 'fabric' ? 'fabric' : 'garment') : undefined);
    return !family || family === type;
  });
}
/** 已接受、仍有未处理条目、且有条目与订单类型一致、且无更新版本/客户停用/暂缓的报价。 */
export function convertibleQuotations(state: QuoteSourceState, type: Domain): MarketQuotation[] {
  const market = state?.market; if (!market) return [];
  return market.quotations.filter(quote => {
    if (quote.status !== 'Accepted') return false;
    const hasNewer = market.quotations.some(x =>
      x.status !== 'Voided'
      && (x.previousId === quote.id || ((x.rootId || x.id) === (quote.rootId || quote.id) && (x.revision || 1) > (quote.revision || 1))),
    );
    if (hasNewer) return false;
    if ((market.relations || []).some(r => r.customerId === quote.customerId && r.status === 'archived')) return false;
    if (relationHoldReason(state as MistState, { customerId: quote.customerId })) return false;
    return convertibleQuoteLines(state, quote, type).length > 0;
  });
}

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

export function OrderSourceDialog({ open, onClose, type, customerId, canWrite, workspaceRevision, onBusyChange }: { open: boolean; onClose: () => void; type: Domain; customerId?: string; canWrite: boolean; workspaceRevision?: number; onBusyChange?: (busy: boolean) => void }) {
  const { go } = useNav(), toast = useToast(), w = useMistWorkspace();
  const state = w.state as (typeof w.state & { market?: MarketState }) | null;
  const session = useOptionalMistSession(), members = workspaceMembers(w.workspace, w.state, session?.user);
  const canConvertQuotation = canWrite && (typeof session?.hasPermission === 'function' ? session.hasPermission('quotations:convert') : true);
  const canChangeOwner = !session || !!session.localMode || (typeof session.hasPermission === 'function' ? session.hasPermission('relations:admin') : true);
  const selfOwnerId = defaultMemberId(members, session?.user?.id);
  const wsLocked = Boolean(w.saving || w.pending || w.pendingCreate);
  const sessionKey = session?.sessionKey ?? '';
  const userId = session?.user?.id != null ? String(session.user.id) : '';
  const workspaceId = w.workspace?.id ?? '';
  const scopeKey = `${sessionKey}:${userId}:${workspaceId}`;
  const renderedRevision = validRevision(workspaceRevision ?? w.workspace?.revision);
  const [kind, setKind] = React.useState<Kind | null>(null), [q, setQ] = React.useState(''), [picked, setPicked] = React.useState(''), [due, setDue] = React.useState(''), [owner, setOwner] = React.useState(''), [lineIds, setLineIds] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false), [failure, setFailure] = React.useState(''), lock = React.useRef<symbol | null>(null), alive = React.useRef(true);
  const onBusyChangeRef = React.useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  React.useEffect(() => {
    onBusyChangeRef.current?.(busy);
    return () => { onBusyChangeRef.current?.(false); };
  }, [busy]);
  const activeScopeRef = React.useRef(scopeKey);
  const prevScopeRef = React.useRef(scopeKey);
  const prevOpenRef = React.useRef(false);
  const epochRef = React.useRef(0);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const openedRevisionRef = React.useRef<number | undefined>(undefined);
  const readLiveRevision = (): number | undefined => {
    const g = validRevision(w.getLiveRevision?.());
    const p = renderedRevisionRef.current;
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const captureRevision = (): number | undefined => {
    const live = readLiveRevision();
    const consumed = consumedRevisionRef.current;
    const activeConsumed = consumed !== undefined && live !== undefined && live > consumed ? undefined : consumed;
    const ack = ackRevisionRef.current;
    const candidate = live !== undefined && ack !== undefined ? Math.max(live, ack) : (ack ?? live);
    if (activeConsumed !== undefined && candidate !== undefined && candidate <= activeConsumed) return undefined;
    return candidate;
  };
  const resolveSubmitRevision = (openedRevision: number | undefined): number | undefined => {
    if (openedRevision === undefined) return undefined;
    const consumed = consumedRevisionRef.current;
    if (consumed !== undefined && openedRevision <= consumed) return undefined;
    return openedRevision;
  };
  const recordCommitted = (usedRevision: number | undefined, receipt: unknown) => {
    const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
    if (nextRev !== undefined) {
      if (consumedRevisionRef.current !== undefined) {
        if (nextRev > consumedRevisionRef.current) consumedRevisionRef.current = undefined;
        else return;
      }
      const live = renderedRevisionRef.current;
      const effective = Math.max(nextRev, live ?? 0, ackRevisionRef.current ?? 0);
      ackRevisionRef.current = live === undefined || effective > live ? effective : undefined;
      return;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined ? usedRevision : Math.max(consumedRevisionRef.current, usedRevision);
      if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= consumedRevisionRef.current) ackRevisionRef.current = undefined;
    }
  };
  React.useLayoutEffect(() => {
    const scopeChanged = prevScopeRef.current !== scopeKey;
    const openChanged = prevOpenRef.current !== open;
    prevScopeRef.current = scopeKey;
    prevOpenRef.current = open;
    activeScopeRef.current = scopeKey;
    renderedRevisionRef.current = renderedRevision;
    if (scopeChanged) {
      epochRef.current += 1;
      lock.current = null;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      openedRevisionRef.current = open ? readLiveRevision() : undefined;
      setKind(null);
      setQ('');
      setPicked('');
      setDue('');
      setOwner(defaultMemberId(members, session?.user?.id));
      setLineIds([]);
      setBusy(false);
      setFailure('');
      return;
    }
    if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
    if (ackRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision >= ackRevisionRef.current) {
      ackRevisionRef.current = undefined;
    }
    if (openChanged) {
      if (open) {
        openedRevisionRef.current = captureRevision();
      } else {
        epochRef.current += 1;
        lock.current = null;
        openedRevisionRef.current = undefined;
        setBusy(false);
        setFailure('');
      }
    }
  }, [scopeKey, renderedRevision, open]);
  React.useEffect(() => { alive.current = true; return () => { alive.current = false; epochRef.current += 1; lock.current = null; }; }, []);
  const locked = busy || wsLocked;
  const hasDraft = Boolean(open && canWrite && !locked && kind === 'quotation' && canConvertQuotation && (picked || due || q.trim()));
  const unsaved = useUnsavedGuard({ dirty: hasDraft });
  const unsavedReleaseRef = React.useRef(unsaved.release);
  unsavedReleaseRef.current = unsaved.release;
  React.useEffect(() => { if (open) { unsavedReleaseRef.current(); setKind(null); setQ(''); setPicked(''); setDue(''); setOwner(defaultMemberId(members, session?.user?.id)); setFailure(''); } else { unsavedReleaseRef.current(); } }, [open, scopeKey]);
  React.useEffect(() => {
    if (open && !canWrite && !busy && !lock.current && !wsLocked) {
      unsavedReleaseRef.current();
      onClose();
      return;
    }
    if (kind === 'quotation' && !canConvertQuotation && !busy && !lock.current) {
      unsavedReleaseRef.current();
      setKind(null);
      setFailure('');
    }
  }, [open, canWrite, kind, canConvertQuotation, busy, wsLocked, onClose]);
  const domainLabel = type === 'fabric' ? '面料' : '成衣';
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const hiddenSourceNames = React.useMemo(
    () => collectHiddenTextTokens(state as MistState | null, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state as MistState | null, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskSourceText = React.useCallback(
    (raw?: string | null) => (raw && hiddenSourceNames.length ? replaceHiddenCounterpartyNames(raw, hiddenSourceNames) : (raw || '')),
    [hiddenSourceNames],
  );
  const stripSourceSearch = React.useCallback(
    (raw?: string | null) => stripHiddenCounterpartyNames(raw, hiddenSourceNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [hiddenSourceNames, canReadCustomers, canReadSuppliers],
  );
  const liveConvertRef = React.useRef({
    state,
    session,
    workspace: w.workspace,
    canWrite,
    canConvertQuotation,
    canChangeOwner,
    selfOwnerId,
    canReadCustomers,
    userId,
  });
  liveConvertRef.current = {
    state,
    session,
    workspace: w.workspace,
    canWrite,
    canConvertQuotation,
    canChangeOwner,
    selfOwnerId,
    canReadCustomers,
    userId,
  };
  const access = w.workspace?.access;
  const manageableIds = access?.manageableCustomerIds;
  const activeCustomerSet = React.useMemo(() => new Set(activeCustomers(state as MistState | null).map(c => c.id)), [state]);
  const computeCollabScope = (srcState: typeof state, srcAccess: typeof access, srcUserId: string) => {
    const ids = srcAccess?.manageableCustomerIds;
    if (!Array.isArray(ids)) return null;
    const customerIds = new Set<string>(ids);
    const devIds = new Set<string>();
    if (!srcState) return { customerIds, devIds };
    const inTeamViews = (k: string, recId?: string) =>
      Boolean(recId && Object.values(srcAccess?.teamViews ?? {}).some(refs => refs?.some(r => r.kind === k && r.id === recId)));
    const collabOpps = (srcState.crm?.opportunities ?? []).filter(o => (Boolean(srcUserId) && o.ownerId === srcUserId) || inTeamViews('opportunity', o.id));
    for (const o of collabOpps) {
      if (o.customerId) customerIds.add(o.customerId);
      for (const did of o.devIds ?? []) devIds.add(did);
    }
    for (const d of srcState.devs ?? []) {
      if ((Boolean(srcUserId) && d.ownerId === srcUserId) || inTeamViews('development', d.id) || devIds.has(d.id)) {
        devIds.add(d.id);
        if (d.customerId) customerIds.add(d.customerId);
      }
    }
    for (const ord of srcState.orders ?? []) {
      if ((!ord.governance || ord.governance.status === 'approved') && ord.customerId && isOrderWritableInScope(ord, srcState as MistState, srcAccess, srcUserId)) {
        customerIds.add(ord.customerId);
      }
    }
    for (const qt of srcState.market?.quotations ?? []) {
      if (qt.approval?.status === 'approved' && qt.customerId && !isQuotationWriteOutOfScope(qt, srcState as MistState, srcAccess, srcUserId)) {
        customerIds.add(qt.customerId);
      }
    }
    return { customerIds, devIds };
  };
  const collabScope = React.useMemo(() => computeCollabScope(state, access, userId), [access, state, userId]);
  const canManageCustomer = React.useCallback(
    (cid?: string) => !cid || !collabScope || collabScope.customerIds.has(cid),
    [collabScope],
  );
  const isDevWritable = React.useCallback(
    (dev: NonNullable<typeof state>['devs'][number] | undefined) => {
      if (!dev) return false;
      if (!dev.customerId) return true;
      const customerActive = canReadCustomers
        ? activeCustomerSet.has(dev.customerId)
        : !Boolean(state?.market?.relations?.some(rel => rel.customerId === dev.customerId && rel.status === 'archived'));
      if (!customerActive) return false;
      if (!collabScope) return true;
      return collabScope.customerIds.has(dev.customerId) || collabScope.devIds.has(dev.id);
    },
    [canReadCustomers, activeCustomerSet, state, collabScope],
  );
  const quotes = convertibleQuotations(state, type).filter(quote => (!customerId || quote.customerId === customerId) && (canManageCustomer(quote.customerId) || (!!state && !isQuotationWriteOutOfScope(quote, state as MistState, access, userId))));
  const versions = (state?.versions || []).filter(version => !version.archivedAt && version.confirmations.at(-1)?.result === 'approved').map(version => ({ version, dev: state!.devs.find(dev => dev.id === version.devId) })).filter(row => row.dev && (developmentDomain(row.dev.values) === 'fabric' ? 'fabric' : 'garment') === type && (!customerId || row.dev.customerId === customerId) && isDevWritable(row.dev));
  const products = (state?.market?.products || []).filter((product: MarketProduct) => {
    if (product.status !== 'active' || product.category !== type) return false;
    if (!state) return true;
    const sourceDev = product.sourceDevId ? (state.devs || []).find(dev => dev.id === product.sourceDevId) : undefined;
    if (sourceDev && developmentInitiator(sourceDev.values) === 'customer' && sourceDev.customerId) {
      if (!isDevWritable(sourceDev)) return false;
    }
    const scopeCustomerId = customerId || sourceDev?.customerId || '';
    return !orderLineSourceProblem(
      { ...(state as MistState), devs: state.devs || [], versions: state.versions || [] },
      { type, customerId: scopeCustomerId, internal: false },
      { sourceProductId: product.id, sourceDevId: product.sourceDevId, sourceVersionId: product.sourceVersionId },
      product.name || product.sku || '产品',
    );
  });
  const pickedQuote = kind === 'quotation' ? quotes.find(quote => quote.id === picked) : undefined;
  const pickedLines = pickedQuote ? convertibleQuoteLines(state, pickedQuote, type) : [];
  const blockers = pickedQuote && state ? quotationConversionBlockers(state, { lines: pickedLines }) : [];
  const allBlocked = blockers.length > 0 && blockers.length >= pickedLines.length;
  const selectable = pickedLines.filter(line => !blockers.some(b => b.lineId === line.id));
  const chosen = lineIds.filter(id => selectable.some(line => line.id === id));
  const blockReason = allBlocked ? `${maskSourceText(quotationConversionBlockerText(blockers[0]))}${blockers.length > 1 ? `，另有 ${blockers.length - 1} 个条目同样未认可` : ''}，不能转订单` : '';
  const customerName = (id: string) => {
    if (!canReadCustomers) return id ? uiText('已隐藏') : uiText('客户不可用');
    const found = state?.customers.find(row => row.id === id);
    return found ? found.name : uiText('客户不可用');
  };
  const match = (text: string) => !q || text.toLowerCase().includes(q.toLowerCase());
  const options: Array<{ kind: Kind; title: string; detail: string; count?: number }> = [
    { kind: 'manual', title: '手工新建', detail: `逐项填写${domainLabel}订单条目` },
    { kind: 'quotation', title: '从报价转单', detail: '客户已接受、仍有未转条目的报价', count: quotes.length },
    { kind: 'version', title: '从开发版本转单', detail: '已获客户认可的开发版本', count: versions.length },
    { kind: 'product', title: '从产品档案复购', detail: `有效的${domainLabel}数字档案`, count: products.length },
  ];
  const choose = (next: Kind) => { setFailure(''); setPicked(''); setQ(''); if (next === 'quotation' && !canConvertQuotation) return; if (next === 'manual') { onClose(); go('orders/new', undefined, { customerId, section: type }); } else setKind(next); };
  const convert = async () => {
    if (lock.current || locked) return;
    const live = liveConvertRef.current;
    if (!live.canWrite || !live.canConvertQuotation) { setFailure('当前账号没有报价转单权限'); return; }
    if (!picked) { setFailure('请选择一份报价'); return; }
    if (!chosen.length) { setFailure('请至少勾选一个条目'); return; }
    if (!due || !owner) { setFailure('请填写订单交期和负责人'); return; }
    if (!isCalendarDay(due.trim())) { setFailure('订单交期须为有效日期（YYYY-MM-DD）'); return; }
    if (!live.canChangeOwner && live.selfOwnerId && owner !== live.selfOwnerId) { setFailure('当前账号无权将订单负责人指定为其他成员'); return; }
    const liveState = live.state;
    if (liveState) {
      const liveQuote = convertibleQuotations(liveState, type).find(qt => qt.id === picked);
      if (!liveQuote) { setFailure('所选报价已变更或不再可转单，请重新选择'); return; }
      if (customerId && liveQuote.customerId !== customerId) { setFailure('所选报价与当前客户不一致，请重新选择'); return; }
      const liveCollab = computeCollabScope(liveState, live.workspace?.access, live.userId);
      const liveCanManageCustomer = !liveQuote.customerId || !liveCollab || liveCollab.customerIds.has(liveQuote.customerId);
      if (isQuotationWriteOutOfScope(liveQuote, liveState as MistState, live.workspace?.access, live.userId) && !liveCanManageCustomer) {
        setFailure('所选报价不在当前可维护范围内');
        return;
      }
      if ((liveState.market?.relations || []).some(r => r.customerId === liveQuote.customerId && r.status === 'archived')) {
        setFailure('客户已停用，不能转订单');
        return;
      }
      const liveHold = relationHoldReason(liveState as MistState, { customerId: liveQuote.customerId }, !live.canReadCustomers);
      if (liveHold) { setFailure(liveHold); return; }
      const liveLines = convertibleQuoteLines(liveState, liveQuote, type);
      const liveBlockers = quotationConversionBlockers(liveState, { lines: liveLines });
      const liveBlockedIds = new Set(liveBlockers.map(b => b.lineId));
      const liveLineIds = new Set(liveLines.map(l => l.id));
      if (chosen.some(id => !liveLineIds.has(id) || liveBlockedIds.has(id))) {
        setFailure('部分勾选条目状态已变化或尚未获需求方认可，请重新核对');
        return;
      }
    }
    const token = Symbol('market.quotation.convert');
    const boundScope = activeScopeRef.current;
    const boundEpoch = epochRef.current;
    const usedRevision = resolveSubmitRevision(openedRevisionRef.current);
    lock.current = token; setBusy(true); setFailure('');
    try {
      const command = { type: 'market.quotation.convert', payload: { id: picked, type, due, ownerId: owner, lineIds: chosen } } as never;
      const receipt = usedRevision === undefined ? await w.run(command) : await w.run(command, { expectedRevision: usedRevision });
      if (!alive.current || activeScopeRef.current !== boundScope || epochRef.current !== boundEpoch) return;
      recordCommitted(usedRevision, receipt);
      const orderId = (receipt.result as { orderId?: string }).orderId;
      if (!orderId) throw new Error('报价已转单，但回执缺少订单编号。请到报价详情核对，勿重复转单。');
      openedRevisionRef.current = undefined;
      unsavedReleaseRef.current();
      toast('已从报价生成订单草稿，待补合同依据后提交主单审批'); onClose(); go('orders/detail', orderId, { customerId, section: type });
    } catch (problem) {
      if (alive.current && activeScopeRef.current === boundScope && epochRef.current === boundEpoch) {
        if (isRevisionConflictError(problem)) {
          consumedRevisionRef.current = undefined;
          const refreshed = readLiveRevision();
          if (refreshed !== undefined) openedRevisionRef.current = refreshed;
        }
        setFailure(problem instanceof Error ? problem.message : '报价未能转单，请重试');
      }
    }
    finally { if (lock.current === token) lock.current = null; if (alive.current && activeScopeRef.current === boundScope && epochRef.current === boundEpoch) setBusy(false); }
  };
  const continueDraft = () => {
    if (!picked) { setFailure(kind === 'version' ? '请选择一个开发版本' : '请选择一份数字档案'); return; }
    unsavedReleaseRef.current();
    onClose();
    if (kind === 'version') go('orders/new', undefined, { customerId, section: type, versionId: picked });
    else go('orders/new', 'product:' + picked, { customerId, section: type });
  };
  const requestClose = () => { if (busy || lock.current || w.saving) return; unsaved.guard(() => { setKind(null); setFailure(''); onClose(); }); };
  const requestBackToKind = () => { if (busy || lock.current || w.saving) return; unsaved.guard(() => { setKind(null); setFailure(''); }); };
  const formLocked = locked || !canWrite || (kind === 'quotation' && !canConvertQuotation);
  const row = (id: string, title: React.ReactNode, sub: React.ReactNode, meta: string) => <button key={id} type="button" role="radio" aria-checked={picked === id} disabled={formLocked} className="mist-choice" style={ROW} data-selected={picked === id || undefined} onClick={() => { if (formLocked) return; setPicked(id); setFailure(''); if (kind === 'quotation') { const quote = quotes.find(x => x.id === id); const lines = quote ? convertibleQuoteLines(state, quote, type) : []; const blocked = quote && state ? quotationConversionBlockers(state, { lines }) : []; setLineIds(lines.filter(line => !blocked.some(b => b.lineId === line.id)).map(line => line.id)); } }}>
    <span className="mist-col" style={{ gap: 2, alignItems: 'flex-start', textAlign: 'left' }}><b>{title}</b><small className="mist-muted">{sub}</small></span><span className="mist-spacer" /><small className="mist-muted">{meta}</small></button>;
  const list = kind === 'quotation' ? quotes.filter(quote => match(`${quote.code} ${canReadCustomers ? stripSourceSearch(customerName(quote.customerId)) : ''} ${stripSourceSearch(quote.season)}`)).map(quote => row(quote.id, <Mono preserve>{quote.code}</Mono>, `${customerName(quote.customerId)} · ${maskSourceText(quote.season) || uiText('未填季节')} · ${convertibleQuoteLines(state, quote, type).length === quote.lines.length ? ui`${quote.lines.length} 个条目` : ui`${convertibleQuoteLines(state, quote, type).length}/${quote.lines.length} 个条目可转`}`, formatMoneyCodeAfter(quote.total, quote.currency)))
    : kind === 'version' ? versions.filter(({ version, dev }) => match(`${dev!.code} ${stripSourceSearch(dev!.name)} ${stripSourceSearch(dev!.style)} ${version.label}`)).map(({ version, dev }) => row(version.id, <><Mono preserve>{dev!.code}</Mono> · {uiText(version.label)}</>, [maskSourceText(dev!.name), maskSourceText(dev!.style), canReadSuppliers ? (maskSourceText(version.factory) || uiText('工厂未填')) : ''].filter(Boolean).join(' · '), canReadCustomers ? (dev!.customer || uiText('未关联客户')) : (dev!.customer ? uiText('已隐藏') : uiText('未关联客户'))))
    : kind === 'product' ? products.filter(product => match(`${product.sku} ${stripSourceSearch(product.name)} ${stripSourceSearch(product.specification)}`)).map(product => row(product.id, <Mono preserve>{product.sku}</Mono>, `${maskSourceText(product.name)} · ${maskSourceText(product.specification) || uiText('规格未填')}`, product.unit ? uiText(product.unit) : uiText('单位未填')))
    : [];
  const title = kind ? options.find(option => option.kind === kind)!.title : `新建${domainLabel}订单`;
  const footer = !kind ? <Button disabled={busy || w.saving} onClick={requestClose}>{uiText("取消")}</Button>
    : <><Button variant="quiet" icon={ArrowLeft} disabled={busy || w.saving} onClick={requestBackToKind}>{uiText("换一种来源")}</Button><span className="mist-spacer" />
      {kind === 'quotation' ? <Button variant="primary" loading={busy} disabled={!canConvertQuotation || locked || !!blockReason || (!!pickedQuote && !chosen.length)} title={uiText(!canWrite ? '当前账号没有订单写权限' : !canConvertQuotation ? '当前账号没有报价转单权限' : blockReason || (pickedQuote && !chosen.length ? '请至少勾选一个条目' : undefined))} data-ai-guide="order-source.convert-submit" data-ai-guide-label={uiText("转为订单草稿")} onClick={() => void convert()}>{uiText("转为订单草稿")}</Button>
        : <Button variant="primary" disabled={!canWrite || locked} data-ai-guide="order-source.continue-draft" data-ai-guide-label={uiText("带入订单草稿")} onClick={continueDraft}>{uiText("带入订单草稿")}</Button>}</>;
  return <><Dialog open={open} onClose={requestClose} title={uiText(title)} width={720} footer={footer}>
    {!canWrite && <Banner variant="notice" tone="neutral" title={uiText("只读")}>{uiText("当前账号没有订单写权限，可以查看来源但不能建立订单。")}</Banner>}
    {failure && <Banner tone="bad" title={uiText("尚未建立订单")}>{failure}</Banner>}
    {blockers.length > 0 && <Banner variant="notice" tone="warn" title={uiText(allBlocked ? '暂不能转订单' : '部分条目暂不能转')}><span data-convert-blockers>{blockers.map(b => <span key={b.lineId} style={{ display: 'block' }}>{maskSourceText(quotationConversionBlockerText(b))}</span>)}{uiText("请先在开发模块记录需求方认可。")}</span></Banner>}
    {!kind && <div className="mist-col" role="group" aria-label={uiText("订单来源")} style={{ gap: 8 }}>{options.map(option => {
      const empty = option.count === 0;
      const guideKey = option.kind === 'manual' ? 'order-source.manual' : option.kind === 'quotation' ? 'order-source.quotation' : undefined;
      const optionAllowed = option.kind === 'quotation' ? canConvertQuotation : canWrite;
      const disabledReason = !canWrite ? '当前账号没有订单写权限' : !optionAllowed ? '当前账号没有报价转单权限' : empty ? '没有可用的来源记录' : undefined;
      return <button key={option.kind} type="button" className="mist-choice" style={ROW} disabled={!optionAllowed || empty} title={uiText(disabledReason)} data-ai-guide={guideKey} data-ai-guide-label={guideKey ? uiText(option.title) : undefined} data-ai-guide-disabled-reason={guideKey && disabledReason ? uiText(disabledReason) : undefined} onClick={() => choose(option.kind)}>
        <span className="mist-col" style={{ gap: 2, alignItems: 'flex-start', textAlign: 'left' }}><b>{uiText(option.title)}</b><small className="mist-muted">{uiText(option.detail)}</small></span><span className="mist-spacer" />{option.count !== undefined && <small className="mist-muted">{uiText(empty ? '暂无可用' : `${option.count} 项可用`)}</small>}</button>;
    })}</div>}
    {kind && <fieldset className="mist-form-lock" disabled={formLocked}><div className="mist-col" style={{ gap: 12 }}>
      <SearchField value={q} onChange={setQ} placeholder={uiText(kind === 'quotation' ? '报价号、客户或季节' : kind === 'version' ? '开发案号、款名或版本' : '产品码、品名或规格')} />
      <div className="mist-col" role="radiogroup" aria-label={uiText("来源记录")} style={{ gap: 6, maxHeight: 320, overflow: 'auto' }}>{list.length ? list : <EmptyState compact title={uiText("没有匹配的来源记录")} />}</div>
      {pickedQuote && <div className="mist-col" role="group" aria-label={uiText("本次转单条目")} style={{ gap: 6 }} data-convert-lines>
        <small className="mist-muted">{uiText("勾选本次转单的条目；未勾选的条目之后可再转另一张订单，或在报价详情标记不再转。")}</small>
        {pickedLines.map(line => { const blocked = blockers.find(b => b.lineId === line.id); return <Checkbox key={line.id} checked={chosen.includes(line.id)} disabled={!!blocked || formLocked} onChange={on => setLineIds(ids => on ? [...ids, line.id] : ids.filter(id => id !== line.id))} label={<span>{maskSourceText(line.name)} · <span className="mist-num">{line.qty} {uiText(line.unit)} × {line.price}</span>{blocked && <small className="mist-tone-warn">{uiText(" · 未获认可，暂不能转")}</small>}</span>} />; })}
      </div>}
      {kind === 'quotation' ? <FormGrid><Field label={uiText("订单交期")} required><TextInput disabled={formLocked} aria-label={uiText("订单交期")} type="date" value={due} onChange={event => setDue(event.target.value)} /></Field><Field label={uiText("负责人")} required><Select disabled={formLocked || !canChangeOwner} aria-label={uiText("负责人")} value={owner} placeholder={uiText("选择负责人")} onChange={event => setOwner(event.target.value)} options={memberSelectOptions(members)} /></Field></FormGrid>
        : <p className="mist-note">{uiText("将带入品名、款号 / 品号与单位；数量、销售单价、交期在草稿中填写，来源会随条目一起保存。")}</p>}
      {kind === 'quotation' && <p className="mist-note">{uiText("报价的条目、数量、单价与币种原样承接；转单后订单为草稿，仍需上传客户 PO / 书面确认并提交主单审批。")}</p>}
    </div></fieldset>}
  </Dialog>{unsaved.dialog}</>;
}
