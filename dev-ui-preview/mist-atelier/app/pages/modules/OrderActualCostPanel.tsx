import type {OrderClaimCostBasis} from '../../../../../server/src/shared/mistClaimCost';
import type {InternalFabricCostBasis} from '../../../../../server/src/shared/mistInternalFabric';
import { interfaceLocale } from '../../../../../services/interfaceLanguage';
import { uiText, ui } from '../../../../../services/interfaceLanguage';
/** 订单核算：费用台账（按出运 / 按订单分摊）+ 每单实际成本与毛利（人民币管理口径）。 */
import React from 'react';
import { Plus, Receipt, TrendingUp, Truck, Wallet } from 'lucide-react';
import { Banner, Button, Card, CardBody, CardHeader, Checkbox, DataTable, Dialog, Drawer, EmptyState, Facts, Field, FormGrid, Pill, Select, StatCard, StatGrid, TextInput, Toolbar, sortTableRows, useToast, type Column, type DataTableSort } from '../../../../../components/mist';
import type { MistCommand, MistState } from '../../../../../server/src/shared/mistWorkspace';
import { mistMoneyMinor } from '../../../../../server/src/shared/mistWorkspacePure';
import { FX_BASIS_LABEL, type FxBasis } from '../../../../../server/src/shared/mistFxRates';
import { ALLOCATION_BASES, EXPENSE_CATEGORIES, activeExpenses, expensePayableBill, orderActualCost, orderExpenses, type AllocationBasis, type ExpenseCategory, type OrderActualCost, type OrderCostLine, type OrderExpense } from '../../../../../server/src/shared/mistOrderCost';
import { relationHoldReason, supplierRelationArchivedReason } from '../../../../../server/src/shared/mistRelationHold';
import { isOrderTerminated } from '../../../../../server/src/shared/mistOrderGovernance';
import { supplierUnavailableReason } from '../../../../../server/src/shared/mistSupplierStatus';
import { downloadModuleCsv, downloadModuleXlsx } from './ModuleWorkbench';
import { REBATE_ACCESS_TEXT, rebateAccess, type RebateAccess } from './RebatePanel';
import { useOptionalMistSession } from '../../runtime/auth';
import { useOptionalMistWorkspace } from '../../runtime/workspace';
import { exactSignedMinor } from '../FinanceWorkspace';
import { useUnsavedGuard } from './useUnsavedGuard';
import { isRevisionConflictError } from './useRevisionLock';
import { isOrderWritableInScope } from './PricingPage';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';

const money = (v: number) => Number.isFinite(v) ? v.toLocaleString(interfaceLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
const cnyText = (v: number | null) => v === null || !Number.isFinite(v) ? '—' : money(v);
const statCny = (v: number | null) => {
  const text = cnyText(v);
  return text === '—' ? text : <span style={{ whiteSpace: 'nowrap', fontSize: 'min(1em, 12cqi)' }}>{text}</span>;
};
const cnyCell = (v: number | null) => v === null || !Number.isFinite(v) ? <span className="mist-note">—</span> : money(v);
const pct = (r: number | null) => r === null || !Number.isFinite(r) ? '—' : (r * 100).toFixed(1) + '%';
const sumCny = <T,>(list: T[], pick: (item: T) => number | null): number | null => {
  if (!list.length) return null;
  let total = BigInt(0);
  for (const item of list) {
    const v = pick(item);
    if (v === null || !Number.isFinite(v)) return null;
    const scaled = exactSignedMinor(v);
    if (scaled === null) return null;
    total += BigInt(scaled);
  }
  const out = Number(total) / 100;
  return Number.isFinite(out) ? out : null;
};
const SHIPMENT_BASES: AllocationBasis[] = ['volume', 'weight', 'value', 'quantity', 'equal', 'manual'];
const ORDER_BASES: AllocationBasis[] = ['value', 'quantity', 'equal', 'manual'];

const STATUS_ORDER = { ok: 0, norate: 1, nocost: 2 } as const;
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
const expenseDraftSnapshot = (
  v: { category: ExpenseCategory; vendor: string; ref: string; date: string; currency: string; amount: string; note: string; scope: 'shipment' | 'orders'; shipmentId: string; basis: AllocationBasis },
  picked: string[],
  manual: Record<string, string>,
) => JSON.stringify({
  v,
  picked: [...picked].sort(),
  manual: Object.entries(manual).filter(([, val]) => val !== '').sort(([a], [b]) => a.localeCompare(b)),
});
type CostRun = (c: MistCommand, options?: { expectedRevision?: number }) => Promise<unknown>;

export function OrderActualCostPanel({ state, asOf, canWrite, busy, inFlight, run,onErrorPresented,materialCostBasis,claimCostBasis,initialOrderId,rebate: rebateChoice,profitHidden: profitHiddenProp,onOpenFx,workspaceRevision }: { claimCostBasis?:ReadonlyArray<OrderClaimCostBasis>|null;materialCostBasis?:ReadonlyArray<InternalFabricCostBasis>|null;initialOrderId?:string;state: MistState; asOf: string; canWrite: boolean; busy: boolean; inFlight?: boolean; run: CostRun; onErrorPresented?:(message:string)=>void; rebate?: RebateAccess; profitHidden?: boolean; onOpenFx?: () => void; workspaceRevision?: number }) {
  const toast = useToast();
  const locale = interfaceLocale(), listSep = locale === 'en-US' ? ', ' : '、', semiSep = locale === 'en-US' ? '; ' : '；';
  const optionalSession = useOptionalMistSession();
  const optionalWorkspace = useOptionalMistWorkspace();
  const wsPending = Boolean(optionalWorkspace?.pending || optionalWorkspace?.pendingCreate);
  const effectiveBusy = busy || wsPending;
  const sessionKey = optionalSession?.sessionKey ?? '';
  const userId = optionalSession?.user?.id != null ? String(optionalSession.user.id) : '';
  const workspaceId = optionalWorkspace?.workspace?.id ?? '';
  const scopeKey = `${sessionKey}:${userId}:${workspaceId}`;
  const renderedRevision = validRevision(workspaceRevision ?? optionalWorkspace?.workspace?.revision);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const activeScopeRef = React.useRef(scopeKey);
  const asOfRef = React.useRef(asOf);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const registerRevisionRef = React.useRef<number | undefined>(undefined);
  const payingRevisionRef = React.useRef<number | undefined>(undefined);
  const voidingRevisionRef = React.useRef<number | undefined>(undefined);
  const syncRevision = (rev: number | undefined) => {
    if (ackRevisionRef.current !== undefined && rev !== undefined && rev >= ackRevisionRef.current) {
      ackRevisionRef.current = undefined;
    }
    if (consumedRevisionRef.current !== undefined && rev !== undefined && rev > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
  };
  const readLiveRevision = (): number | undefined => {
    const liveGetter = validRevision(optionalWorkspace?.getLiveRevision?.());
    return renderedRevisionRef.current !== undefined && liveGetter !== undefined
      ? Math.max(renderedRevisionRef.current, liveGetter)
      : (liveGetter ?? renderedRevisionRef.current);
  };
  const captureRevision = (): number | undefined => {
    const live = readLiveRevision();
    syncRevision(live);
    if (ackRevisionRef.current !== undefined) {
      return live !== undefined && live > ackRevisionRef.current ? live : ackRevisionRef.current;
    }
    if (consumedRevisionRef.current !== undefined) {
      return undefined;
    }
    return live;
  };
  const resolveSubmitRevision = (openedRevision: number | undefined): number | undefined => {
    if (openedRevision === undefined) return undefined;
    if (consumedRevisionRef.current !== undefined && openedRevision <= consumedRevisionRef.current) {
      return undefined;
    }
    return openedRevision;
  };
  const recordCommitted = (usedRevision: number | undefined, receipt: unknown) => {
    const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
    if (nextRev !== undefined) {
      if (consumedRevisionRef.current !== undefined) {
        if (nextRev > consumedRevisionRef.current) {
          consumedRevisionRef.current = undefined;
        } else {
          return;
        }
      }
      const live = renderedRevisionRef.current;
      const effective = Math.max(nextRev, live ?? 0, ackRevisionRef.current ?? 0);
      ackRevisionRef.current = live === undefined || effective > live ? effective : undefined;
      return;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined
        ? usedRevision
        : Math.max(consumedRevisionRef.current, usedRevision);
      if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= consumedRevisionRef.current) {
        ackRevisionRef.current = undefined;
      }
    }
  };
  // 退税金额不可读时不显示退税，也不显示可反推退税的含退税毛利；毛利改按不含退税口径。
  const access = rebateChoice ?? rebateAccess(state, optionalWorkspace?.workspace?.access?.hidden, optionalSession ? optionalSession.hasPermission('sensitive:tax_base') : undefined), shown = access === 'full', hiddenText = access === 'full' ? '' : REBATE_ACCESS_TEXT[access];
  // 内部供料加成率受 sensitive:profit 保护；无此权限时不展示可能被低估成本而虚高的毛利/毛利率，并提示已隐藏。
  const profitHidden = profitHiddenProp ?? (optionalSession ? !optionalSession.hasPermission('sensitive:profit') : false);
  const markupHiddenLabel = `${uiText('内部加成率')}${locale === 'en-US' ? ': ' : '：'}${uiText('已隐藏')}`;
  const costHiddenLabel = `${uiText('采购成本')}${locale === 'en-US' ? ': ' : '：'}${uiText('已隐藏')}`;
  const marginOf = (r: OrderActualCost) => shown ? r.marginIn : r.marginEx, rateOf = (r: OrderActualCost) => shown ? r.rateIn : r.marginEx === null || !r.revenueCny ? null : r.marginEx / r.revenueCny;
  const [basisChoice, setBasis] = React.useState<FxBasis | null>(null), [month, setMonth] = React.useState(asOf.slice(0, 7));
  const basis: FxBasis = basisChoice ?? ((state.fxRecords || []).some(r => r.kind === 'settlement' && !r.reversed) ? 'actual' : 'period');
  const [open, setOpen] = React.useState<string | null>(initialOrderId ?? null), [register, setRegister] = React.useState(false), [voiding, setVoiding] = React.useState<OrderExpense | null>(null), [reason, setReason] = React.useState(''), [showVoided, setShowVoided] = React.useState(false), [paying, setPaying] = React.useState<OrderExpense | null>(null), [payForm, setPayForm] = React.useState({ supplierId: '', invoiceNo: '', due: '', taxAmount: '' });
  const [payInitialSnapshot, setPayInitialSnapshot] = React.useState<string | null>(null);
  const [voidError, setVoidError] = React.useState(''), [payError, setPayError] = React.useState('');
  const [payableBusy, setPayableBusy] = React.useState(false), [voidBusy, setVoidBusy] = React.useState(false);
  const [costSort, setCostSort] = React.useState<DataTableSort | null>(null);
  const basisReady = materialCostBasis !== null && claimCostBasis !== null;
  const voidDirty = !!voiding && reason !== '';
  const payDirty = !!paying && payInitialSnapshot !== null && JSON.stringify(payForm) !== payInitialSnapshot;
  const voidUnsaved = useUnsavedGuard({ dirty: basisReady && voidDirty && !wsPending });
  const payUnsaved = useUnsavedGuard({ dirty: basisReady && payDirty && !wsPending });
  const voidReleaseRef = React.useRef(voidUnsaved.release);
  const payReleaseRef = React.useRef(payUnsaved.release);
  const live = React.useRef(true);
  const epochRef = React.useRef(0);
  const payableLockRef = React.useRef<symbol | null>(null);
  const voidLockRef = React.useRef<symbol | null>(null);
  const prevScopeRef = React.useRef({ sessionKey, userId, workspaceId });
  React.useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      epochRef.current += 1;
      payableLockRef.current = null;
      voidLockRef.current = null;
    };
  }, []);
  React.useLayoutEffect(() => {
    asOfRef.current = asOf;
  }, [asOf]);
  React.useLayoutEffect(() => {
    voidReleaseRef.current = voidUnsaved.release;
    payReleaseRef.current = payUnsaved.release;
  }, [voidUnsaved.release, payUnsaved.release]);
  React.useLayoutEffect(() => {
    activeScopeRef.current = scopeKey;
    renderedRevisionRef.current = renderedRevision;
    const prev = prevScopeRef.current;
    prevScopeRef.current = { sessionKey, userId, workspaceId };
    const switched =
      (prev.sessionKey !== sessionKey && (prev.sessionKey !== '' || sessionKey !== '')) ||
      (prev.userId && prev.userId !== userId) ||
      (prev.workspaceId && prev.workspaceId !== workspaceId);
    if (switched) {
      epochRef.current += 1;
      payableLockRef.current = null;
      voidLockRef.current = null;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      registerRevisionRef.current = undefined;
      payingRevisionRef.current = undefined;
      voidingRevisionRef.current = undefined;
      voidReleaseRef.current();
      payReleaseRef.current();
      setPayableBusy(false);
      setVoidBusy(false);
      setBasis(null);
      setMonth(asOfRef.current.slice(0, 7));
      setOpen(null);
      setRegister(false);
      setVoiding(null);
      setReason('');
      setShowVoided(false);
      setPaying(null);
      setPayInitialSnapshot(null);
      setPayForm({ supplierId: '', invoiceNo: '', due: '', taxAmount: '' });
      setVoidError('');
      setPayError('');
      setCostSort(null);
      return;
    }
    syncRevision(renderedRevision);
  }, [scopeKey, renderedRevision]);
  const canReadSuppliers = !optionalSession || optionalSession.hasPermission('suppliers:read');
  const canReadCustomers = !optionalSession || optionalSession.hasPermission('relations:read');
  const stateRef = React.useRef(state);
  stateRef.current = state;
  const canWriteRef = React.useRef(canWrite);
  canWriteRef.current = canWrite;
  const canReadSuppliersRef = React.useRef(canReadSuppliers);
  canReadSuppliersRef.current = canReadSuppliers;
  const hiddenCounterpartyNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskCostText = (raw?: string) => (raw && hiddenCounterpartyNames.length ? replaceHiddenCounterpartyNames(raw, hiddenCounterpartyNames) : raw || '');
  const costAccess = optionalWorkspace?.workspace?.access;
  const isRowScoped = Array.isArray(costAccess?.manageableCustomerIds);
  const isExpenseOrderWritable = (oid?: string) => !isRowScoped || Boolean(oid && isOrderWritableInScope(state.orders.find(o => o.id === oid), state, costAccess, userId));
  const isExpenseShipmentWritable = (sh?: MistState['fulfillment']['shipments'][number]) =>
    Boolean(sh && !sh.hiddenCount && (!isRowScoped || ((sh.lines?.length ?? 0) > 0 && sh.lines.every(l => isExpenseOrderWritable(l.orderId)))));
  const isExpenseWritable = (e: OrderExpense) => {
    if ((e as OrderExpense & { hiddenCount?: number }).hiddenCount) return false;
    if (e.scope === 'shipment') {
      if (isRowScoped && !e.shipmentId) return false;
      if (e.shipmentId && !isExpenseShipmentWritable((state.fulfillment?.shipments || []).find(s => s.id === e.shipmentId))) return false;
    }
    if (!isRowScoped) return true;
    const shares = e.shares || [];
    return shares.length > 0 && shares.every(sh => Boolean(sh.orderId) && isExpenseOrderWritable(sh.orderId));
  };
  const payingWritable = !paying || (canReadSuppliers && isExpenseWritable(paying));
  const voidingWritable = !voiding || isExpenseWritable(voiding);
  const closeBlocked = inFlight ?? busy;
  React.useEffect(() => {
    if ((!canWrite || !basisReady) && !closeBlocked && !voidBusy && !payableBusy && !voidLockRef.current && !payableLockRef.current) {
      voidUnsaved.release();
      payUnsaved.release();
      registerRevisionRef.current = undefined;
      voidingRevisionRef.current = undefined;
      payingRevisionRef.current = undefined;
      setRegister(false);
      setVoiding(null);
      setReason('');
      setVoidError('');
      setPaying(null);
      setPayInitialSnapshot(null);
      setPayError('');
    }
  }, [canWrite, basisReady, closeBlocked, voidBusy, payableBusy, voidUnsaved.release, payUnsaved.release]);
  React.useEffect(() => {
    if (!payingWritable && paying && !closeBlocked && !payableBusy && !payableLockRef.current) {
      payUnsaved.release();
      payingRevisionRef.current = undefined;
      setPaying(null);
      setPayForm({ supplierId: '', invoiceNo: '', due: '', taxAmount: '' });
      setPayInitialSnapshot(null);
      setPayError('');
    }
  }, [payingWritable, paying, closeBlocked, payableBusy, payUnsaved.release]);
  React.useEffect(() => {
    if (!voidingWritable && voiding && !closeBlocked && !voidBusy && !voidLockRef.current) {
      voidUnsaved.release();
      voidingRevisionRef.current = undefined;
      setVoiding(null);
      setReason('');
      setVoidError('');
    }
  }, [voidingWritable, voiding, closeBlocked, voidBusy, voidUnsaved.release]);
  if(materialCostBasis===null)return <div className="mist-col"><Banner tone="warn" title={uiText(state.partialExpenses !== undefined ? '当前范围无法核对完整成本' : '内部供料成本依据未读取')}/>{(state.partialExpenses?.length ?? 0)>0 && <Card><CardHeader title={uiText('部分可见费用')} /><div className="mist-card-body mist-col" role="list" aria-label={uiText('部分可见费用')}>{state.partialExpenses!.map(expense=><div className="mist-col" role="listitem" key={expense.id}><div className="mist-row"><span>{expense.code} · {uiText(EXPENSE_CATEGORIES[expense.category])}</span><span className="mist-spacer"/><span>{uiText('另含其他范围业务')}</span></div>{expense.shares.map(share=><div className="mist-row" key={share.orderId}><span>{share.orderCode}</span><span className="mist-spacer"/><span>{money(share.amount)} {expense.currency}</span></div>)}</div>)}</div></Card>}</div>;
  if(claimCostBasis===null)return <Banner tone="warn" title={uiText('售后核算依据未读取')}/>;
  const eligibleSuppliers = canReadSuppliers ? (state.market?.suppliers || []).filter(x => !supplierUnavailableReason(x, asOf) && !relationHoldReason(state, { supplierId: x.id }) && !supplierRelationArchivedReason(state, x.id)) : [];
  const purchaseSupplierById = new Map((state.fulfillment?.purchases || []).map(p => [p.id, p.supplier]));
  const sanitizePurchaseCostLine = (line: OrderCostLine): OrderCostLine => {
    if (canReadSuppliers) return line;
    const match = /^(?:pur|ded|est|mk):(.+)$/.exec(line.key);
    const supName = match ? purchaseSupplierById.get(match[1]) : undefined;
    if (supName && line.label.includes(supName)) {
      return { ...line, label: line.label.split(supName).join(uiText('已隐藏')) };
    }
    return line;
  };
  const orders = state.orders.filter(o => !o.governance || o.governance.status === 'approved');
  const orderById = new Map(state.orders.map(o => [o.id, o]));
  const internalSupplyOrderIds = new Set(state.orders.filter(o => o.governance?.contract?.internalSupply).map(o => o.id));
  const hasInternalSupply = internalSupplyOrderIds.size > 0;
  const affectedFromAllocations = new Set<string>();
  if (profitHidden && hasInternalSupply) {
    for (const a of state.internalFabricAllocations || []) {
      if (a.status === 'active' && a.orderId !== a.fabricOrderId && internalSupplyOrderIds.has(a.fabricOrderId)) affectedFromAllocations.add(a.orderId);
    }
  }
  const purchaseOrderIdById = new Map((state.fulfillment?.purchases || []).map(p => [p.id, p.orderId]));
  const rowUsesInternalSupply = (r: OrderActualCost) => {
    if (!hasInternalSupply) return false;
    if (affectedFromAllocations.has(r.orderId)) return true;
    return r.purchases.some(l => {
      const match = /^(?:pur|ded|est|mk):(.+)$/.exec(l.key);
      if (!match) return false;
      const srcOrderId = purchaseOrderIdById.get(match[1]);
      return !!srcOrderId && srcOrderId !== r.orderId && internalSupplyOrderIds.has(srcOrderId);
    });
  };
  const costHiddenForRow = (r: OrderActualCost) => Boolean(r.costMasked) || (profitHidden && rowUsesInternalSupply(r));
  const profitHiddenForRow = (r: OrderActualCost) => profitHidden || costHiddenForRow(r);
  const rowErrors: Array<{ orderId: string; code: string; message: string }> = [];
  const rows = orders.flatMap(o => {
    try {
      return [orderActualCost(state, o.id, basis, month, asOf, materialCostBasis, claimCostBasis)];
    } catch (e) {
      rowErrors.push({ orderId: o.id, code: o.code, message: e instanceof Error ? e.message : String(e) });
      return [];
    }
  }).sort((a, b) => (STATUS_ORDER[a.status] - STATUS_ORDER[b.status]) || ((profitHiddenForRow(a) ? -Infinity : (rateOf(a) ?? 0)) - (profitHiddenForRow(b) ? -Infinity : (rateOf(b) ?? 0))) || a.code.localeCompare(b.code));
  const ok = rows.filter(r => r.status === 'ok' && !r.internal), internalRows = rows.filter(r => r.status === 'ok' && r.internal), total = (pick: (r: OrderActualCost) => number | null, list = ok) => sumCny(list, pick);
  const anyCostMasked = ok.some(r => Boolean(r.costMasked));
  const anyProfitInternalAffected = profitHidden && ok.some(rowUsesInternalSupply);
  const anyCostAffected = anyCostMasked || anyProfitInternalAffected;
  const anyMarginAffected = profitHidden || anyCostAffected;
  const summaryHiddenLabel = anyProfitInternalAffected && anyCostMasked ? `${costHiddenLabel} · ${markupHiddenLabel}` : anyProfitInternalAffected ? markupHiddenLabel : anyCostMasked ? costHiddenLabel : uiText('已隐藏');
  const rowHiddenLabel = (r: OrderActualCost) => (profitHidden && rowUsesInternalSupply(r))
    ? (r.costMasked ? `${costHiddenLabel} · ${markupHiddenLabel}` : markupHiddenLabel)
    : costHiddenLabel;
  const anyInternalCostAffected = internalRows.some(costHiddenForRow);
  const t = { revenue: total(r => r.revenueCny), purchase: total(r => r.purchaseCny), expense: total(r => r.expenseCny), margin: total(marginOf), internalCost: total(r => r.costCny, internalRows) };
  const expenses = showVoided ? orderExpenses(state) : activeExpenses(state);
  const detail = rows.find(r => r.orderId === open);
  const columns: Column<OrderActualCost>[] = [
    { key: 'code', header: '订单', width: 'minmax(120px, 1.25fr)', render: r => <div className="mist-col" style={{ gap: 2 }}><b>{r.code}</b><small className="mist-muted">{canReadCustomers ? r.customer : uiText('已隐藏')}</small></div> },
    { key: 'rev', header: '收入 CNY', width: 'minmax(90px, 0.95fr)', align: 'right', render: r => r.internal ? <Pill tone="neutral">{uiText("内部订单")}</Pill> : cnyCell(r.revenueCny) },
    { key: 'pur', header: '采购 CNY', width: 'minmax(90px, 0.95fr)', align: 'right', render: r => costHiddenForRow(r) ? <span className="mist-note">{uiText('已隐藏')}</span> : cnyCell(r.purchaseCny) },
    { key: 'exp', header: '费用 CNY', width: 'minmax(88px, 0.9fr)', align: 'right', render: r => r.expenses.length ? cnyCell(r.expenseCny) : <span className="mist-note">{uiText("未登记")}</span> },
    { key: 'rebate', header: '退税', width: 'minmax(88px, 0.9fr)', align: 'right', render: r => r.internal ? '—' : r.domestic ? <span className="mist-note" style={{ whiteSpace: 'normal' }}>{uiText('内销不适用')}</span> : !shown ? <span className="mist-note" style={{ whiteSpace: 'normal' }}>{uiText(hiddenText)}</span> : r.rebate.used ? money(r.rebate.used) : '—' },
    { key: 'margin', header: shown ? '实际毛利（含退税）' : '实际毛利（不含退税）', width: 'minmax(110px, 1.15fr)', align: 'right', render: r => { if (r.internal) return <span className="mist-note">{uiText("成本 ")}{costHiddenForRow(r) ? uiText('已隐藏') : cnyCell(r.costCny)}</span>; if (profitHiddenForRow(r)) return <span className="mist-note">{uiText('已隐藏')}</span>; const m = marginOf(r); return m === null ? <span className="mist-note">—</span> : <b className={m < 0 ? 'mist-tone-bad' : undefined}>{money(m)}</b>; }, sortValue: r => r.internal || profitHiddenForRow(r) ? -Infinity : marginOf(r) ?? -Infinity },
    { key: 'rate', header: '毛利率', width: '68px', align: 'right', render: r => r.internal ? '—' : profitHiddenForRow(r) ? <span className="mist-note">{uiText('已隐藏')}</span> : pct(rateOf(r)) },
    { key: 'status', header: '状态', width: 'minmax(150px, 1.6fr)', render: r => <>{r.status === 'norate' ? <Pill tone="warn">{ui`缺 ${r.missing.join(listSep)} 汇率`}</Pill> : r.costMasked ? <Pill tone="neutral">{uiText("采购价已隐藏")}</Pill> : r.status === 'nocost' ? <Pill tone="neutral">{uiText("无已批准采购")}</Pill> : r.estimated ? <Pill tone="neutral">{uiText("含暂估")}</Pill> : <Pill tone="ok">{uiText("无暂估")}</Pill>}{r.pendingPurchases > 0 && <div className="mist-note">{ui`${r.pendingPurchases} 张采购未批准，未计入`}</div>}</> },
  ];
  const payableBlockerFor = (e: OrderExpense): string => {
    if (e.scope === 'shipment') {
      const sh = (state.fulfillment?.shipments || []).find(s => s.id === e.shipmentId);
      if (sh?.state === 'cancelled') return '对应出运已取消，不能转应付';
    }
    for (const share of e.shares) {
      const ord = state.orders.find(o => o.id === share.orderId);
      if (!ord) continue;
      if (isOrderTerminated(ord)) return '分摊订单已终止，不能转应付';
      if (ord.governance?.cancellation?.status === 'pending') return '分摊订单正在取消审批中，不能转应付';
    }
    return '';
  };
  const payingIsCny = paying ? paying.currency.trim().toUpperCase() === 'CNY' : true;
  const payDueTrimmed = payForm.due.trim();
  const payDueError = paying && payDueTrimmed
    ? (!isCalendarDay(payDueTrimmed)
        ? '付款到期日无效'
        : (payDueTrimmed < paying.date ? '付款到期日不能早于费用日期' : ''))
    : '';
  const payTaxError = (() => {
    if (!paying || !payingIsCny) return '';
    const raw = payForm.taxAmount.trim();
    if (!raw) return '';
    if (!/^\d{1,12}(\.\d{1,2})?$/.test(raw)) return '税额须为非负、最多两位小数的金额';
    let taxMinor: number;
    let expenseMinor: number;
    try {
      taxMinor = mistMoneyMinor(Number(raw));
      expenseMinor = mistMoneyMinor(paying.amount);
    } catch {
      return '税额须为非负、最多两位小数的金额';
    }
    if (taxMinor < 0 || taxMinor >= expenseMinor) return '税额须小于费用含税金额';
    return '';
  })();
  const expenseColumns: Column<OrderExpense>[] = [
    { key: 'code', header: '编号', width: 'minmax(112px, 1.05fr)', render: e => <div className="mist-col" style={{ gap: 2 }}><b>{e.code}</b><small className="mist-muted">{e.date}</small></div> },
    { key: 'cat', header: '类别', width: 'minmax(100px, 0.95fr)', render: e => uiText(EXPENSE_CATEGORIES[e.category]) },
    { key: 'vendor', header: '收款方 / 单据', width: 'minmax(110px, 1.1fr)', preserveCell: true, render: e => [canReadSuppliers ? e.vendor : (e.vendor ? uiText('已隐藏') : ''), maskCostText(e.ref)].filter(Boolean).join(' · ') || '—' },
    { key: 'amount', header: '金额', width: 'minmax(102px, 0.95fr)', align: 'right', render: e => `${e.currency} ${money(e.amount)}` },
    { key: 'scope', header: '分摊', width: 'minmax(140px, 1.4fr)', render: e => <div className="mist-col" style={{ gap: 2 }}><span>{e.scope === 'shipment' ? ui`出运 ${e.shipmentCode}` : uiText('指定订单')} · {uiText(ALLOCATION_BASES[e.basis])}</span><small className="mist-muted">{e.shares.map(s => `${s.orderCode} ${money(s.amount)}`).join(semiSep)}</small></div> },
    { key: 'payable', header: '应付', width: 'minmax(118px, 1.15fr)', render: e => { const bill = expensePayableBill(state, e); const writable = isExpenseWritable(e); const pBlocker = bill || e.voided ? '' : payableBlockerFor(e); return bill ? <Pill tone="ok">{bill.code}</Pill> : e.voided ? null : canWrite && canReadSuppliers && writable ? <Button size="sm" variant="quiet" disabled={effectiveBusy || payableBusy || !!pBlocker} title={pBlocker ? uiText(pBlocker) : undefined} aria-label={ui`转应付 ${e.code}`} data-ai-sensitive="false" onClick={() => { const nextPayForm = { supplierId: canReadSuppliers ? (eligibleSuppliers.find(x => x.name === e.vendor)?.id || '') : '', invoiceNo: e.ref, due: '', taxAmount: '' }; payingRevisionRef.current = captureRevision(); payUnsaved.restore(); setPayError(''); setPayInitialSnapshot(JSON.stringify(nextPayForm)); setPayForm(nextPayForm); setPaying(e); }}>{uiText("转应付")}</Button> : <span className="mist-note">{uiText("未转")}</span>; } },
    { key: 'state', header: '', width: 'minmax(84px, 0.8fr)', render: e => e.voided ? <Pill tone="neutral">{uiText("已作废")}</Pill> : canWrite && isExpenseWritable(e) && !expensePayableBill(state, e) ? <Button size="sm" variant="quiet" disabled={effectiveBusy || voidBusy} aria-label={ui`作废此条 ${e.code}`} data-ai-sensitive="false" onClick={() => { voidingRevisionRef.current = captureRevision(); voidUnsaved.restore(); setVoidError(''); setReason(''); setVoiding(e); }}>{uiText("作废此条")}</Button> : null },
  ];
  const sortedRows = sortTableRows(rows, columns, costSort);
  const exportCsv = (format: 'csv' | 'xlsx' = 'csv') => (format === 'xlsx' ? (name: string, headers: string[], rows: unknown[][]) => downloadModuleXlsx(name.replace(/\.csv$/, '.xlsx'), [{ name: '订单核算', headers, rows }]) : downloadModuleCsv)(`订单核算-${FX_BASIS_LABEL[basis]}-${asOf}.csv`, ['订单', '客户', '类型', '收入CNY', '采购CNY', '费用CNY', '退税CNY', '毛利不含退税', '毛利含退税', '毛利率%', '状态'],
    sortedRows.map(r => { const cHidden = costHiddenForRow(r); const pHidden = profitHiddenForRow(r); const rate = rateOf(r); return [r.code, canReadCustomers ? r.customer : '已隐藏', r.internal ? '内部订单' : '对外订单', r.internal ? '' : r.revenueCny ?? '', cHidden ? '已隐藏' : r.purchaseCny ?? '', r.expenseCny ?? '', r.internal ? '' : r.domestic ? '内销不适用' : shown ? r.rebate.used : hiddenText, pHidden ? '已隐藏' : r.marginEx ?? '', pHidden ? '已隐藏' : shown ? r.marginIn ?? '' : hiddenText, pHidden ? '已隐藏' : rate !== null && Number.isFinite(rate) ? (rate * 100).toFixed(1) : '', r.status === 'norate' ? '缺汇率' : r.costMasked ? '采购价已隐藏' : r.status === 'nocost' ? '无已批准采购' : r.estimated ? '含暂估' : '无暂估']; }));
  const closeVoid = () => { voidUnsaved.release(); voidingRevisionRef.current = undefined; setVoiding(null); setReason(''); setVoidError(''); };
  const closePaying = () => { payUnsaved.release(); payingRevisionRef.current = undefined; setPaying(null); setPayInitialSnapshot(null); setPayError(''); };
  const requestCloseVoid = () => { if (closeBlocked || voidBusy || voidLockRef.current) return; voidUnsaved.guard(closeVoid); };
  const requestClosePaying = () => { if (closeBlocked || payableBusy || payableLockRef.current) return; payUnsaved.guard(closePaying); };
  const closeRegister = () => { registerRevisionRef.current = undefined; setRegister(false); };
  const doPayable = async () => {
    if (!canWriteRef.current || !canReadSuppliersRef.current || !paying || !isExpenseWritable(paying) || effectiveBusy || payableBusy || payableLockRef.current) return;
    if (payDueError) { setPayError(payDueError); return; }
    if (payTaxError) { setPayError(payTaxError); return; }
    const liveState = stateRef.current;
    const liveSupplier = (liveState.market?.suppliers || []).find(s => s.id === payForm.supplierId);
    if (!liveSupplier || supplierUnavailableReason(liveSupplier, asOfRef.current) || supplierRelationArchivedReason(liveState, liveSupplier.id) || relationHoldReason(liveState, { supplierId: liveSupplier.id })) {
      setPayError('所选供应商当前不可用，请重新选择');
      return;
    }
    const token = Symbol('doPayable');
    const boundScope = activeScopeRef.current;
    const epoch = epochRef.current;
    const usedRevision = resolveSubmitRevision(payingRevisionRef.current);
    const wasDirty = payDirty;
    payableLockRef.current = token;
    if (wasDirty) payUnsaved.release();
    setPayableBusy(true);
    setPayError('');
    try {
      const cmd = { type: 'cost.expense.payable', payload: { id: paying.id, supplierId: payForm.supplierId, invoiceNo: payForm.invoiceNo, due: payDueTrimmed, taxAmount: payingIsCny ? payForm.taxAmount.trim() : '' } } as MistCommand;
      const receipt = usedRevision === undefined ? await run(cmd) : await run(cmd, { expectedRevision: usedRevision });
      if (!live.current || activeScopeRef.current !== boundScope || epoch !== epochRef.current) return;
      payUnsaved.release();
      recordCommitted(usedRevision, receipt);
      payingRevisionRef.current = undefined;
      setPaying(null);
      setPayInitialSnapshot(null);
      setPayError('');
      toast('已转入应付待办，可按票申请付款');
    } catch (e) {
      if (!live.current || activeScopeRef.current !== boundScope || epoch !== epochRef.current) return;
      if (isRevisionConflictError(e)) {
        consumedRevisionRef.current = undefined;
        const refreshed = captureRevision();
        if (refreshed !== undefined) payingRevisionRef.current = refreshed;
      }
      if (wasDirty) payUnsaved.restore();
      const message = e instanceof Error && e.message ? e.message : '操作失败，请重试';
      setPayError(message);
      onErrorPresented?.(message);
    } finally {
      if (payableLockRef.current === token) payableLockRef.current = null;
      if (live.current && activeScopeRef.current === boundScope && epoch === epochRef.current) setPayableBusy(false);
    }
  };
  const doVoid = async () => {
    if (!canWrite || !voiding || !isExpenseWritable(voiding) || effectiveBusy || voidBusy || voidLockRef.current) return;
    const token = Symbol('doVoid');
    const boundScope = activeScopeRef.current;
    const epoch = epochRef.current;
    const usedRevision = resolveSubmitRevision(voidingRevisionRef.current);
    const wasDirty = voidDirty;
    voidLockRef.current = token;
    if (wasDirty) voidUnsaved.release();
    setVoidBusy(true);
    setVoidError('');
    try {
      const cmd = { type: 'cost.expense.void', payload: { id: voiding.id, reason } } as MistCommand;
      const receipt = usedRevision === undefined ? await run(cmd) : await run(cmd, { expectedRevision: usedRevision });
      if (!live.current || activeScopeRef.current !== boundScope || epoch !== epochRef.current) return;
      voidUnsaved.release();
      recordCommitted(usedRevision, receipt);
      voidingRevisionRef.current = undefined;
      setVoiding(null);
      setReason('');
      setVoidError('');
      toast('费用已作废');
    } catch (e) {
      if (!live.current || activeScopeRef.current !== boundScope || epoch !== epochRef.current) return;
      if (isRevisionConflictError(e)) {
        consumedRevisionRef.current = undefined;
        const refreshed = captureRevision();
        if (refreshed !== undefined) voidingRevisionRef.current = refreshed;
      }
      if (wasDirty) voidUnsaved.restore();
      const message = e instanceof Error && e.message ? e.message : '操作失败，请重试';
      setVoidError(message);
      onErrorPresented?.(message);
    } finally {
      if (voidLockRef.current === token) voidLockRef.current = null;
      if (live.current && activeScopeRef.current === boundScope && epoch === epochRef.current) setVoidBusy(false);
    }
  };
  return <div data-order-actual-cost>
    <Toolbar right={<span className="mist-row">{canWrite && <Button icon={Plus} variant="primary" disabled={effectiveBusy} data-ai-sensitive="false" onClick={() => { registerRevisionRef.current = captureRevision(); setRegister(true); }}>{uiText("登记费用")}</Button>}<Button onClick={() => exportCsv('csv')}>{uiText("导出 CSV")}</Button><Button onClick={() => exportCsv('xlsx')}>{uiText("导出 Excel")}</Button></span>}>
      <Field label={uiText("折算口径")}><Select aria-label={uiText("核算折算口径")} value={basis} onChange={e => setBasis(e.target.value as FxBasis)} options={(['actual', 'period', 'quote'] as FxBasis[]).map(b => ({ value: b, label: ui`人民币 · ${uiText(FX_BASIS_LABEL[b])}` }))} /></Field>
      {basis !== 'quote' && <Field label={uiText("暂估月份")}><TextInput type="month" aria-label={uiText("核算暂估月份")} value={month} onChange={e => setMonth(e.target.value)} /></Field>}
    </Toolbar>
    {basis !== 'quote' && rows.some(r => r.status === 'norate') && <div className="mist-section"><Banner tone="warn" title={uiText("部分订单缺少折算汇率")} actions={onOpenFx ? <Button size="sm" data-ai-sensitive="false" onClick={onOpenFx}>{uiText("去维护汇率 / 结汇")}</Button> : undefined}>{uiText("在「财务管理 › 账户与余额」维护月末汇率或登记结汇后，即可自动核算人民币收入与毛利。")}</Banner></div>}
    {rowErrors.length > 0 && <div className="mist-section"><Banner tone="warn" title={ui`${rowErrors.length} 张订单核算数据异常，已跳过展示`}>{rowErrors.slice(0, 5).map(e => `${e.code}：${e.message}`).join('；')}</Banner></div>}
    {profitHidden && hasInternalSupply && <div className="mist-section" data-internal-markup-hidden><Banner tone="warn" title={markupHiddenLabel} preserveTitle /></div>}
    <StatGrid cols={internalRows.length > 0 ? 5 : 4}>
      <StatCard icon={Wallet} label={ui`收入 CNY · ${ok.length} 单`} value={statCny(t.revenue)} />
      <StatCard icon={Receipt} label={uiText("采购成本")} value={anyCostAffected ? uiText('已隐藏') : statCny(t.purchase)} />
      <StatCard icon={Truck} label={uiText("分摊费用")} value={statCny(t.expense)} />
      <StatCard icon={TrendingUp} label={uiText(shown ? "实际毛利 · 含退税" : "实际毛利 · 不含退税")} value={anyMarginAffected ? uiText('已隐藏') : statCny(t.margin)} foot={anyMarginAffected ? summaryHiddenLabel : ui`毛利率 ${pct(t.revenue && t.margin !== null ? t.margin / t.revenue : null)}`} />
      {internalRows.length > 0 && <StatCard icon={Receipt} label={ui`内部订单成本 · ${internalRows.length} 单`} value={anyInternalCostAffected ? uiText('已隐藏') : statCny(t.internalCost)} />}
    </StatGrid>
    <section className="mist-section"><Card><CardHeader title={uiText("订单实际核算")} />
      <DataTable ariaLabel={uiText("订单实际核算")} rows={sortedRows} rowKey={r => r.orderId} columns={columns} sort={costSort} onSortChange={setCostSort} sortRowsExternally minWidth={940} onRowClick={r => setOpen(r.orderId)} empty={<EmptyState title={uiText("没有已生效订单")} compact />} />
    </Card></section>
    <section className="mist-section"><Card><CardHeader title={uiText("费用台账")} tools={<Checkbox checked={showVoided} onChange={setShowVoided} label={uiText("显示已作废")} />} />
      <DataTable ariaLabel={uiText("费用台账")} rows={expenses} rowKey={e => e.id} columns={expenseColumns} minWidth={900} empty={<EmptyState title={uiText("还没有登记费用")} compact />} />
    </Card></section>
    <Drawer open={!!detail} onClose={() => setOpen(null)} size="lg" title={detail ? `${detail.code} ${uiText('实际核算')}` : uiText('实际核算')} preserveTitle sub={detail?[canReadCustomers ? detail.customer : uiText('已隐藏'),uiText(FX_BASIS_LABEL[basis]),...(detail.estimated?[uiText('含暂估')]:[])].join(' · '):undefined} preserveSub>
      {detail && <div className="mist-content-flow" data-order-cost-detail={detail.orderId}>
        {(detail.internal ? (['purchases', 'expenses'] as const) : (['revenue', 'purchases', 'expenses'] as const)).map(k => (
          k === 'purchases' && costHiddenForRow(detail)
            ? <Card key={k}><CardHeader title={uiText('采购成本')} sub={uiText('已隐藏')} /><CardBody><span className="mist-note">{rowHiddenLabel(detail)}</span></CardBody></Card>
            : <CostBlock key={k} title={uiText({ revenue: '收入', purchases: '采购成本', expenses: '分摊费用' }[k])} rows={k === 'purchases' ? (profitHidden ? detail.purchases.filter(line => !line.key.startsWith('mk:')) : detail.purchases).map(sanitizePurchaseCostLine) : detail[k]} />
        ))}
        {!!detail.includedCredits?.length&&<CostBlock title={uiText('已含贷项')} rows={detail.includedCredits}/>}
        {detail.internal ? <Card><CardBody><Facts items={[{label:uiText('实际成本'),value:costHiddenForRow(detail)?uiText('已隐藏'):cnyCell(detail.costCny)},...(!profitHidden&&detail.internalSale?[{label:ui`内部收入（加成 ${detail.internalSale.markupPercent}%）`,value:cnyCell(detail.internalSale.revenueCny)},{label:uiText('内部利润'),value:cnyCell(detail.internalSale.profitCny)}]:profitHidden&&(orderById.get(detail.orderId)?.governance?.contract?.internalSupply||rowUsesInternalSupply(detail))?[{label:uiText('内部加成率'),value:uiText('已隐藏')}]:[]),...(detail.costMasked?[{label:uiText('采购成本'),value:uiText('已隐藏')}]:[])]}/></CardBody></Card> : <>
        <Card><CardHeader title={uiText("出口退税")} sub={detail.domestic ? uiText('内销不适用') : shown ? ui`应退 ${money(detail.rebate.expected)} · 核准 ${money(detail.rebate.approved)} · 已到账 ${money(detail.rebate.received)}` : uiText(hiddenText)} /></Card>
        <Card><CardBody><Facts items={[
          ...(detail.costMasked?[{label:uiText('采购成本'),value:uiText('已隐藏')}]:[]),
          ...(profitHidden&&rowUsesInternalSupply(detail)?[{label:uiText('内部加成率'),value:uiText('已隐藏')}]:[]),
          {label:uiText('毛利 · 不含退税'),value:profitHiddenForRow(detail)?uiText('已隐藏'):detail.marginEx===null?'—':money(detail.marginEx)},
          {label:uiText('毛利 · 含退税'),value:profitHiddenForRow(detail)?uiText('已隐藏'):!shown?uiText(hiddenText):detail.marginIn===null?'—':money(detail.marginIn)},
          ...(profitHiddenForRow(detail)?[{label:uiText('毛利率'),value:uiText('已隐藏')}]:rateOf(detail)===null?[]:[{label:uiText('毛利率'),value:pct(rateOf(detail))}]),
        ]}/></CardBody></Card></>}
      </div>}
    </Drawer>
    {register && <RegisterExpense key={scopeKey} state={state} asOf={asOf} canWrite={canWrite} canReadCustomers={canReadCustomers} isOrderWritable={isExpenseOrderWritable} isShipmentWritable={isExpenseShipmentWritable} busy={effectiveBusy} inFlight={closeBlocked} openedRevision={registerRevisionRef.current} revisionBox={registerRevisionRef} onConflictRefresh={() => { consumedRevisionRef.current = undefined; const refreshed = captureRevision(); if (refreshed !== undefined) registerRevisionRef.current = refreshed; return refreshed; }} resolveSubmitRevision={resolveSubmitRevision} run={run} onCommitted={(usedRevision, receipt) => { recordCommitted(usedRevision, receipt); }} onErrorPresented={onErrorPresented} onClose={closeRegister} onDone={() => { registerRevisionRef.current = undefined; setRegister(false); toast('费用已登记并分摊'); }} />}
    <Dialog open={!!voiding} onClose={requestCloseVoid} tone="bad" title={ui`作废 ${voiding?.code ?? ''}`} preserveTitle description={uiText("作废后不再计入订单成本，原记录保留。")} footer={<><Button disabled={closeBlocked || voidBusy} onClick={requestCloseVoid}>{uiText("取消")}</Button><Button variant="danger" loading={voidBusy} disabled={effectiveBusy || voidBusy || !reason.trim()} onClick={() => void doVoid()}>{uiText("作废此条")}</Button></>}>
      {voidError && <Banner tone="bad" title={uiText(voidError)} preserveTitle />}
      <fieldset className="mist-form-lock" disabled={effectiveBusy || voidBusy}><Field label={uiText("作废原因")}><TextInput aria-label={uiText("作废原因")} disabled={effectiveBusy || voidBusy} value={reason} onChange={e => setReason(e.target.value)} /></Field></fieldset>
    </Dialog>
    <Dialog open={!!paying && canReadSuppliers} onClose={requestClosePaying} title={ui`转应付 ${paying?.code ?? ''}`} preserveTitle description={paying ? ui`${uiText(EXPENSE_CATEGORIES[paying.category])} · ${paying.amount} ${paying.currency}。生成应付票据后在「财务管理 › 应付待办」按票申请付款；成本仍按费用台账计，不重复计入。` : undefined} preserveDescription footer={<><Button disabled={closeBlocked || payableBusy} onClick={requestClosePaying}>{uiText("取消")}</Button><Button variant="primary" loading={payableBusy} disabled={effectiveBusy || payableBusy || !payForm.supplierId || !payForm.invoiceNo.trim() || !payForm.due || !!payDueError || !!payTaxError} onClick={() => void doPayable()}>{uiText("转应付")}</Button></>}>
      {payError && <Banner tone="bad" title={uiText(payError)} preserveTitle />}
      <fieldset className="mist-form-lock" disabled={effectiveBusy || payableBusy}><FormGrid>
        <Field label={uiText("收款供应商")} required hint={uiText("货代、报关行等须先在供应商管理建档")}><Select aria-label={uiText("收款供应商")} disabled={effectiveBusy || payableBusy} value={payForm.supplierId} onChange={e => setPayForm({ ...payForm, supplierId: e.target.value })} options={[{ value: '', label: '选择供应商' }, ...eligibleSuppliers.map(x => ({ value: x.id, label: `${x.code} · ${canReadSuppliers ? x.name : uiText('已隐藏')}`, preserveLabel: true }))]} /></Field>
        <Field label={uiText("发票号")} required><TextInput aria-label={uiText("发票号")} disabled={effectiveBusy || payableBusy} value={payForm.invoiceNo} onChange={e => setPayForm({ ...payForm, invoiceNo: e.target.value })} /></Field>
        <Field label={uiText("付款到期日")} required error={payDueError ? uiText(payDueError) : undefined}><TextInput aria-label={uiText("付款到期日")} disabled={effectiveBusy || payableBusy} type="date" min={paying?.date} value={payForm.due} onChange={e => setPayForm({ ...payForm, due: e.target.value })} /></Field>
        <Field label={uiText("税额")} error={payTaxError ? uiText(payTaxError) : undefined} hint={!payingIsCny ? uiText('仅人民币费用可登记增值税税额') : undefined}><TextInput aria-label={uiText("税额")} disabled={effectiveBusy || payableBusy || !payingIsCny} type="number" min={0} step="0.01" value={payingIsCny ? payForm.taxAmount : ''} onChange={e => setPayForm({ ...payForm, taxAmount: e.target.value })} /></Field>
      </FormGrid></fieldset>
    </Dialog>
    {voidUnsaved.dialog}
    {payUnsaved.dialog}
  </div>;
}

function CostBlock({ title, rows }: { title: string; rows: OrderCostLine[] }) {
  const cols: Column<OrderCostLine>[] = [
    { key: 'label', header: '项目', width: 'minmax(220px, 2.4fr)', render: r => <span className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}><span>{uiText(r.label)}</span>{r.estimated ? <Pill tone="neutral">{uiText("暂估")}</Pill> : null}</span> },
    { key: 'amount', header: '原币', width: 'minmax(112px, 1.15fr)', align: 'right', render: r => `${r.currency} ${money(r.amount)}` },
    { key: 'cny', header: 'CNY', width: 'minmax(96px, 0.95fr)', align: 'right', render: r => cnyCell(r.cny) },
  ];
  const sources=[...new Map(rows.filter(r=>r.fx).map(r=>[r.currency+' '+r.fx!.label,r])).values()];
  return <section className="mist-section"><Card><CardHeader title={uiText(title)} />{sources.length>0&&<CardBody><Facts items={sources.map(r=>({label:uiText("汇率依据"),value:r.currency+" · "+uiText(r.fx!.label.replace(/（暂估）$/,''))}))}/></CardBody>}<DataTable ariaLabel={uiText(title)} rows={rows} rowKey={r => r.key} columns={cols} empty={<EmptyState title={uiText("无")} compact />} /></Card></section>;
}

function RegisterExpense({ state, asOf, canWrite = true, canReadCustomers = true, isOrderWritable, isShipmentWritable, busy, inFlight, openedRevision, revisionBox, onConflictRefresh, resolveSubmitRevision, run, onCommitted, onErrorPresented, onClose, onDone }: { state: MistState; asOf: string; canWrite?: boolean; canReadCustomers?: boolean; isOrderWritable?: (oid?: string) => boolean; isShipmentWritable?: (sh?: MistState['fulfillment']['shipments'][number]) => boolean; busy: boolean; inFlight?: boolean; openedRevision?: number; revisionBox?: React.MutableRefObject<number | undefined>; onConflictRefresh?: () => number | undefined; resolveSubmitRevision: (rev: number | undefined) => number | undefined; run: CostRun; onCommitted: (usedRevision: number | undefined, receipt: unknown) => void; onErrorPresented?:(message:string)=>void; onClose: () => void; onDone: () => void }) {
  const live = React.useRef(true);
  const submitLockRef = React.useRef<symbol | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  React.useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      submitLockRef.current = null;
    };
  }, []);
  const asOfRef = React.useRef(asOf);
  asOfRef.current = asOf;
  const shipments = state.fulfillment.shipments.filter(s => s.state !== 'cancelled' && (!isShipmentWritable || isShipmentWritable(s)));
  const orders = state.orders.filter(o => !isOrderTerminated(o) && (!o.governance || o.governance.status === 'approved') && (!isOrderWritable || isOrderWritable(o.id)));
  const validShipmentIds = new Set(shipments.map(s => s.id));
  const validOrderIds = new Set(orders.map(o => o.id));
  const validShipmentKey = shipments.map(s => s.id).join('\0');
  const validOrderKey = orders.map(o => o.id).join('\0');
  const [v, setV] = React.useState({ category: 'freight' as ExpenseCategory, vendor: '', ref: '', date: asOf, currency: 'USD', amount: '', note: '', scope: (shipments.length ? 'shipment' : 'orders') as 'shipment' | 'orders', shipmentId: '', basis: (shipments.length ? 'volume' : 'value') as AllocationBasis });
  const [picked, setPicked] = React.useState<string[]>([]), [manual, setManual] = React.useState<Record<string, string>>({}), [error, setError] = React.useState('');
  React.useEffect(() => {
    setV(cur => (cur.shipmentId && !validShipmentIds.has(cur.shipmentId) ? { ...cur, shipmentId: '' } : cur));
  }, [validShipmentKey]);
  React.useEffect(() => {
    setPicked(cur => (cur.some(id => !validOrderIds.has(id)) ? cur.filter(id => validOrderIds.has(id)) : cur));
    setManual(cur => {
      const keys = Object.keys(cur);
      if (!keys.some(id => !validOrderIds.has(id))) return cur;
      const next: Record<string, string> = {};
      for (const k of keys) if (validOrderIds.has(k)) next[k] = cur[k];
      return next;
    });
  }, [validOrderKey]);
  const [initialSnapshot] = React.useState(() => expenseDraftSnapshot(v, picked, manual));
  const optionalWs = useOptionalMistWorkspace();
  const wsPending = Boolean(optionalWs?.pending || optionalWs?.pendingCreate);
  const regLocked = busy || submitting || wsPending || !canWrite;
  const dirty = expenseDraftSnapshot(v, picked, manual) !== initialSnapshot;
  const regUnsaved = useUnsavedGuard({ dirty: dirty && canWrite && !wsPending });
  const set = (patch: Partial<typeof v>) => setV(x => ({ ...x, ...patch }));
  const bases = v.scope === 'shipment' ? SHIPMENT_BASES : ORDER_BASES;
  const validPicked = picked.filter(id => validOrderIds.has(id));
  const scopeOrders = v.scope === 'shipment' ? [...new Set((validShipmentIds.has(v.shipmentId) ? shipments.find(s => s.id === v.shipmentId)?.lines.map(l => l.orderId) : []) ?? [])] : validPicked;
  const code = (id: string) => state.orders.find(o => o.id === id)?.code ?? id;
  const closeBlocked = inFlight ?? busy;
  const requestClose = () => {
    if (closeBlocked || submitting || submitLockRef.current) return;
    regUnsaved.guard(onClose);
  };
  const submit = async () => {
    if (!canWrite || busy || wsPending || submitting || submitLockRef.current) return;
    const expenseDate = v.date.trim();
    if (!isCalendarDay(expenseDate) || expenseDate > asOfRef.current) {
      setError('费用日期须为有效日期且不能晚于今天');
      return;
    }
    if (v.scope === 'shipment') {
      if (!v.shipmentId || !validShipmentIds.has(v.shipmentId)) {
        setError('请选择当前可维护范围内的出运');
        return;
      }
    } else if (!validPicked.length || validPicked.length !== picked.length) {
      setError('请选择当前可维护范围内的订单');
      return;
    }
    const trimmedAmount = v.amount.trim();
    if (!/^\d{1,12}(\.\d{1,2})?$/.test(trimmedAmount)) {
      setError('金额须为最多两位小数的非负数');
      return;
    }
    const numericAmount = Number(trimmedAmount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setError('费用金额须大于 0');
      return;
    }
    let manualPayload: Array<{ orderId: string; amount: string }> | undefined;
    if (v.basis === 'manual') {
      const targetMinor = mistMoneyMinor(numericAmount);
      let sumMinor = 0;
      manualPayload = [];
      for (const orderId of scopeOrders) {
        const raw = String(manual[orderId] ?? '').trim();
        if (!/^\d{1,12}(\.\d{1,2})?$/.test(raw)) {
          setError('手工分摊各单金额须为最多两位小数的非负数');
          return;
        }
        const m = mistMoneyMinor(Number(raw));
        if (!(m >= 0)) {
          setError('手工分摊各单金额不能为负数');
          return;
        }
        sumMinor += m;
        manualPayload.push({ orderId, amount: raw });
      }
      if (sumMinor !== targetMinor) {
        setError('手工分摊各单金额合计须与费用总额一致');
        return;
      }
    }
    const token = Symbol('registerExpense');
    const usedRevision = resolveSubmitRevision(revisionBox ? revisionBox.current : openedRevision);
    const wasDirty = dirty;
    submitLockRef.current = token;
    if (wasDirty) regUnsaved.release();
    setSubmitting(true);
    setError('');
    try {
      const cmd = { type: 'cost.expense.register', payload: { ...v, amount: trimmedAmount, ...(v.scope === 'shipment' ? { shipmentId: v.shipmentId } : { orderIds: validPicked }), ...(manualPayload ? { manual: manualPayload } : {}) } } as MistCommand;
      const receipt = usedRevision === undefined ? await run(cmd) : await run(cmd, { expectedRevision: usedRevision });
      if (live.current) {
        regUnsaved.release();
        onCommitted(usedRevision, receipt);
        onDone();
      }
    } catch (e) { if(live.current){ if (isRevisionConflictError(e)) onConflictRefresh?.(); if (wasDirty) regUnsaved.restore(); const message=e instanceof Error?e.message:'登记失败';setError(message);onErrorPresented?.(message);} }
    finally { if (submitLockRef.current === token) submitLockRef.current = null; if (live.current) setSubmitting(false); }
  };
  return <><Dialog open onClose={requestClose} title={uiText("登记费用")} width={640}
    footer={<><Button disabled={closeBlocked || submitting} onClick={requestClose}>{uiText("取消")}</Button><Button variant="primary" loading={submitting} disabled={regLocked || !v.amount.trim() || !scopeOrders.length} onClick={() => void submit()}>{uiText("登记并分摊")}</Button></>}>
    {error && <Banner tone="bad" title={uiText(error)} preserveTitle />}
    <fieldset className="mist-form-lock mist-col" disabled={regLocked}>
    <FormGrid>
      <Field label={uiText("费用类别")}><Select aria-label={uiText("费用类别")} disabled={regLocked} value={v.category} onChange={e => set({ category: e.target.value as ExpenseCategory })} options={Object.entries(EXPENSE_CATEGORIES).map(([value, label]) => ({ value, label }))} /></Field>
      <Field label={uiText("费用日期")}><TextInput type="date" aria-label={uiText("费用日期")} disabled={regLocked} value={v.date} max={asOf} onChange={e => set({ date: e.target.value })} /></Field>
      <Field label={uiText("币种")}><Select aria-label={uiText("费用币种")} disabled={regLocked} value={v.currency} onChange={e => set({ currency: e.target.value })} options={['USD', 'CNY', 'EUR', 'GBP', 'JPY', 'HKD'].map(c => ({ value: c, label: c }))} /></Field>
      <Field label={uiText("金额")}><TextInput aria-label={uiText("费用金额")} disabled={regLocked} inputMode="decimal" value={v.amount} onChange={e => set({ amount: e.target.value })} /></Field>
      <Field label={uiText("收款方")}><TextInput aria-label={uiText("收款方")} disabled={regLocked} value={v.vendor} onChange={e => set({ vendor: e.target.value })} /></Field>
      <Field label={uiText("发票 / 单据号")}><TextInput aria-label={uiText("发票或单据号")} disabled={regLocked} value={v.ref} onChange={e => set({ ref: e.target.value })} /></Field>
      <Field label={uiText("分摊范围")}><Select aria-label={uiText("分摊范围")} disabled={regLocked} value={v.scope} onChange={e => { const scope = e.target.value as 'shipment' | 'orders'; set({ scope, basis: scope === 'shipment' ? 'volume' : 'value' }); }} options={[{ value: 'shipment', label: '按出运' }, { value: 'orders', label: '按订单' }]} /></Field>
      <Field label={uiText("分摊口径")}><Select aria-label={uiText("分摊口径")} disabled={regLocked} value={v.basis} onChange={e => set({ basis: e.target.value as AllocationBasis })} options={bases.map(b => ({ value: b, label: ALLOCATION_BASES[b] }))} /></Field>
    </FormGrid>
    {v.scope === 'shipment' ? <Field label={uiText("出运")} required><Select aria-label={uiText("出运")} disabled={regLocked} value={v.shipmentId} onChange={e => set({ shipmentId: e.target.value })} options={[{value:'',label:'请选择出运'},...shipments.map(s => ({ value: s.id, label: s.customer ? `${s.code} · ${canReadCustomers ? s.customer : uiText('已隐藏')}` : s.code, preserveLabel: true }))]} /></Field>
      : <div className="mist-col" role="group" aria-label={uiText("选择订单")} style={{ gap: 4, maxHeight: 200, overflow: 'auto' }}>{orders.map(o => <Checkbox key={o.id} disabled={regLocked} checked={validPicked.includes(o.id)} onChange={c => setPicked(p => c ? [...p, o.id] : p.filter(x => x !== o.id))} label={`${o.code} · ${o.customer ? (canReadCustomers ? o.customer : uiText('已隐藏')) : ''}${o.customer ? ' · ' : ''}${o.currency}`} preserveLabel />)}</div>}
    {v.basis === 'manual' && <div className="mist-col" style={{ gap: 4 }}>{scopeOrders.map(id => <Field key={id} label={ui`${code(id)} 分摊金额`}><TextInput aria-label={ui`${code(id)} 分摊金额`} disabled={regLocked} inputMode="decimal" value={manual[id] ?? ''} onChange={e => setManual(m => ({ ...m, [id]: e.target.value }))} /></Field>)}</div>}
    <Field label={uiText("备注")}><TextInput aria-label={uiText("费用备注")} disabled={regLocked} value={v.note} onChange={e => set({ note: e.target.value })} /></Field>
    </fieldset>
  </Dialog>{regUnsaved.dialog}</>;
}
