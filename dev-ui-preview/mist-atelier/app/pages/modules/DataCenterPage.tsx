import React from 'react';
import { ArrowRight, Building2, Database, Download, RefreshCw, ShieldCheck, Upload } from 'lucide-react';
import { ui, uiText, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { Button, Card, CardBody, CardHeader, DataTable, EmptyState, MistPage, Mono, PageHeader, Pagination, Pill, StatCard, StatGrid, Switch, Tabs, useToast } from '../../../../../components/mist';
import { PageNavigationGuardContext, runPageNavigationGuards, type PageNavigationGuard } from '../../../../../components/mist/pageNavigation';
import { isOpeningInvoice } from '../../../../../server/src/shared/mistOpeningBalance';
import { isDomesticOrder } from '../../../../../server/src/shared/mistDomesticTrade';
import { mistImportPermission, type MistImportKind } from '../../../../../server/src/shared/mistImport';
import type { View } from '../../../../../types';
import type { useMistWorkspace } from '../../runtime/workspace';
import { NO_OPENING_BALANCE_EVENT, hasOpeningLedgerRecords, noOpeningBalanceStorageKey, readNoOpeningBalanceConfirmed, writeNoOpeningBalanceConfirmed } from '../SetupChecklist';
import { BaseDataImportButton } from './BaseDataImport';
import { businessWhen } from './pageKit';
import { downloadModuleCsv } from './ModuleWorkbench';
import { sanitizeExportFilename } from '../../runtime/exportRequests';
import { visibleWorkspaceEvents } from '../../runtime/eventVisibility';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { PlatformErrorNotice, usePlatform } from './platformShared';

/** 关联完整性检查的可见范围：目标集合被读权限隐藏或按行级范围裁剪时不出判定，避免把「不可见」报成「不存在」。 */
export type PlatformDataIssueScope = { hidden?: readonly string[]; rowScoped?: boolean };

const ISSUE_PAGE_SIZE = 20;

function firstById<T extends { id: string }>(items: readonly T[]): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) if (!map.has(item.id)) map.set(item.id, item);
  return map;
}

function addToGroupSet(map: Map<string, Set<string>>, groupKey: string, value: string) {
  let set = map.get(groupKey);
  if (!set) {
    set = new Set<string>();
    map.set(groupKey, set);
  }
  set.add(value);
}

function platformDataIssueScan(state: NonNullable<ReturnType<typeof useMistWorkspace>['state']>, scope?: PlatformDataIssueScope) {
  const issues: Array<{ id: string; kind: string; code: string; detail: string }> = [];
  const checks: string[] = [];
  const hidden = new Set(scope?.hidden ?? []), visible = (key: string) => !hidden.has(key), whole = scope?.rowScoped !== true;
  const purchases = state.fulfillment?.purchases ?? [], shipments = state.fulfillment?.shipments ?? [], documents = state.fulfillment?.documents ?? [], productions = state.productions ?? [], customers = state.customers ?? [], suppliers = state.market?.suppliers ?? [], quotations = state.market?.quotations ?? [], payableBills = state.payables?.bills ?? [];
  const ordersById = firstById(state.orders);
  const devsById = firstById(state.devs);
  const sampleRequestIds = new Set((state.sampleRequests ?? []).map(r => r.id));
  const invoiceIds = new Set(state.invoices.map(i => i.id));
  const receiptIds = new Set(state.receipts.map(r => r.id));
  const bankAccountIds = new Set((state.bankAccounts ?? []).map(a => a.id));
  const purchaseIds = new Set(purchases.map(p => p.id));
  const shipmentIds = new Set(shipments.map(x => x.id));
  const issuedCiShipmentIds = new Set<string>();
  for (const d of documents) if (d.type === 'CI' && d.status === 'issued') issuedCiShipmentIds.add(d.shipmentId);
  const productionIds = new Set(productions.map(p => p.id));
  const customerIds = new Set(customers.map(c => c.id));
  const supplierIds = new Set(suppliers.map(s => s.id));
  const isDomesticShipmentIndexed = (x: (typeof shipments)[number]) => {
    if (x.tradeScope === 'domestic') return true;
    if (x.tradeScope === 'export') return false;
    const lines = x.lines || [];
    if (!lines.length) return false;
    return lines.every(line => isDomesticOrder(ordersById.get(line.orderId)));
  };
  const invoiceCustomerIdIndexed = (i: (typeof state.invoices)[number]) =>
    i.customerId || (i.devId ? devsById.get(i.devId)?.customerId || undefined : ordersById.get(i.orderId)?.customerId);

  if (whole && visible('orders')) {
    checks.push('订单条目→订单');
    for (const l of state.orderLines) if (!ordersById.has(l.orderId)) issues.push({ id: 'line:' + l.id, kind: '订单条目', code: l.style || l.name, detail: '关联订单不可见或不存在' });
  }
  if (whole && visible('receivables') && visible('orders')) {
    checks.push('发票→订单');
    for (const i of state.invoices) {
      if (isOpeningInvoice(i)) continue;
      if (i.devId) {
        if (visible('products') && !devsById.has(i.devId)) issues.push({ id: 'invoice:' + i.id, kind: '发票', code: i.code, detail: '关联开发案不可见或不存在' });
        continue;
      }
      if (i.sampleRequestId) {
        if (visible('products') && !sampleRequestIds.has(i.sampleRequestId)) issues.push({ id: 'invoice:' + i.id, kind: '发票', code: i.code, detail: '关联索样申请不可见或不存在' });
        continue;
      }
      if (!ordersById.has(i.orderId)) issues.push({ id: 'invoice:' + i.id, kind: '发票', code: i.code, detail: '关联订单不可见或不存在' });
    }
  }
  if (whole && visible('receivables') && visible('receipts')) {
    checks.push('核销明细→发票/到账');
    for (const a of state.allocations) if (!invoiceIds.has(a.invoiceId) || !receiptIds.has(a.receiptId)) issues.push({ id: 'allocation:' + a.id, kind: '核销明细', code: a.id, detail: '关联发票或到账流水不可见或不存在' });
  }
  // fin57：采购无关联订单、离港出运无有效 CI、到账未归属公司账户（已登记账户时）。
  if (whole && visible('procurement') && visible('orders')) {
    checks.push('采购合同→订单');
    for (const p of purchases) if (p.state !== 'cancelled' && !ordersById.has(p.orderId)) issues.push({ id: 'purchase:' + p.id, kind: '采购合同', code: p.code, detail: '关联订单不可见或不存在' });
  }
  if (whole && visible('shipments') && visible('customs') && visible('orders')) {
    checks.push('出运→CI');
    for (const x of shipments) if (x.state === 'departed' && !isDomesticShipmentIndexed(x) && !issuedCiShipmentIds.has(x.id)) issues.push({ id: 'shipment:' + x.id, kind: '出运', code: x.code, detail: '已离港但没有有效的 CI' });
  }
  if (whole && visible('receipts') && visible('bankAccounts')) {
    checks.push('到账流水→公司账户');
    const hasBankAccounts = bankAccountIds.size > 0;
    for (const r of state.receipts) {
      if (!r.accountId) {
        if (hasBankAccounts) issues.push({ id: 'receipt:' + r.id, kind: '到账流水', code: r.code, detail: '未归属公司银行账户' });
      } else if (!bankAccountIds.has(r.accountId)) {
        issues.push({ id: 'receipt-account:' + r.id, kind: '到账流水', code: r.code, detail: '关联银行账户不可见或不存在' });
      }
    }
  }
  // 扩展关系：目标集合可能因读权限或行级范围不可见，只在来源与目标均确定可见时判定。客户与供应商档案全公司共享，不受行级范围裁剪。
  if (whole && visible('production') && visible('orders')) { checks.push('生产→订单'); for (const job of productions) if (!ordersById.has(job.orderId)) issues.push({ id: 'production-order:' + job.id, kind: '生产', code: job.code, detail: '关联订单不可见或不存在' }); }
  if (whole && visible('production') && visible('procurement')) { checks.push('生产→采购合同'); for (const job of productions) if (job.sourcePurchaseId && !purchaseIds.has(job.sourcePurchaseId)) issues.push({ id: 'production-purchase:' + job.id, kind: '生产', code: job.code, detail: '关联采购合同不可见或不存在' }); }
  if (whole && visible('customs') && visible('shipments')) { checks.push('单据→出运'); for (const d of documents) if (!shipmentIds.has(d.shipmentId)) issues.push({ id: 'document:' + d.id, kind: '单据', code: d.number || d.title, detail: '关联出运不可见或不存在' }); }
  if (visible('orders') && visible('relations')) { checks.push('订单→客户'); for (const o of state.orders) if (o.customerId && !customerIds.has(o.customerId)) issues.push({ id: 'order-customer:' + o.id, kind: '订单', code: o.code, detail: '关联客户不可见或不存在' }); }
  if (visible('procurement') && visible('suppliers')) { checks.push('采购合同→供应商'); for (const p of purchases) if (p.state !== 'cancelled' && p.supplierId && !supplierIds.has(p.supplierId)) issues.push({ id: 'purchase-supplier:' + p.id, kind: '采购合同', code: p.code, detail: '关联供应商不可见或不存在' }); }
  if (visible('receivables') && visible('relations')) { checks.push('发票→客户'); for (const i of state.invoices) { const customerId = invoiceCustomerIdIndexed(i); if (customerId && !customerIds.has(customerId)) issues.push({ id: 'invoice-customer:' + i.id, kind: '发票', code: i.code, detail: '关联客户不可见或不存在' }); } }
  if (whole && visible('qc') && visible('orders') && visible('products') && visible('production')) {
    checks.push('质检任务→来源对象');
    const versionsByDevId = new Map<string, Set<string>>();
    for (const v of state.versions) addToGroupSet(versionsByDevId, v.devId, v.id);
    const orderLinesByOrderId = new Map<string, Set<string>>();
    for (const l of state.orderLines) addToGroupSet(orderLinesByOrderId, l.orderId, l.id);
    for (const t of state.fulfillment?.qcTasks ?? []) {
      const s = t.source;
      const missing = s.kind === 'version'
        ? !devsById.has(s.devId) || !versionsByDevId.get(s.devId)?.has(s.versionId)
        : !ordersById.has(s.orderId) || !orderLinesByOrderId.get(s.orderId)?.has(s.lineId) || (!!s.productionId && !productionIds.has(s.productionId));
      if (missing) issues.push({ id: 'qc-source:' + t.id, kind: '质检任务', code: t.code, detail: '关联来源对象不可见或不存在' });
    }
  }
  // 核实无合法空值/外部值的扩展关联：供应商与客户档案全公司共享（mistDataScopeCore.ts），不受行级范围裁剪；采购合同受行级裁剪故须 whole。
  if (visible('payables') && visible('suppliers')) {
    checks.push('供应商票据→供应商');
    for (const b of payableBills) if (b.state !== 'void' && b.supplierId && !supplierIds.has(b.supplierId)) issues.push({ id: 'bill-supplier:' + b.id, kind: '供应商票据', code: b.code, detail: '关联供应商不可见或不存在' });
  }
  if (whole && visible('payables') && visible('procurement')) {
    checks.push('供应商票据→采购合同');
    for (const b of payableBills) if (b.state !== 'void' && (b.lines ?? []).some(l => l.purchaseId && !purchaseIds.has(l.purchaseId))) issues.push({ id: 'bill-purchase:' + b.id, kind: '供应商票据', code: b.code, detail: '关联采购合同不可见或不存在' });
  }
  if (visible('quotations') && visible('relations')) {
    checks.push('报价→客户');
    for (const q of quotations) if (q.status !== 'Voided' && q.customerId && !customerIds.has(q.customerId)) issues.push({ id: 'quotation-customer:' + q.id, kind: '报价', code: q.code, detail: '关联客户不可见或不存在' });
  }
  return { issues, checks };
}

export function platformDataIssues(state: NonNullable<ReturnType<typeof useMistWorkspace>['state']>, scope?: PlatformDataIssueScope) {
  return platformDataIssueScan(state, scope).issues;
}

/** 本次实际检查的关联范围，空态按此说明，避免「关联问题 0」被读成全量通过。 */
export function platformDataIssueChecks(state: NonNullable<ReturnType<typeof useMistWorkspace>['state']>, scope?: PlatformDataIssueScope) {
  return platformDataIssueScan(state, scope).checks;
}

export function DataCenterPage() {
  const locale = useInterfaceLanguage();
  const w = usePlatform(), toast = useToast();
  const parentNavGuard = React.useContext(PageNavigationGuardContext);
  const childGuardsRef = React.useRef<Array<{ guard: PageNavigationGuard; active: boolean }>>([]);
  const registerChildGuard = React.useCallback((guard: PageNavigationGuard) => {
    const entry = { guard, active: true };
    childGuardsRef.current.push(entry);
    const unregParent = parentNavGuard?.(guard);
    return () => {
      entry.active = false;
      childGuardsRef.current = childGuardsRef.current.filter(item => item !== entry);
      unregParent?.();
    };
  }, [parentNavGuard]);
  const guardChildLeave = React.useCallback((proceed: () => void) => {
    runPageNavigationGuards(childGuardsRef.current, proceed);
  }, []);
  const [tab, setTab] = React.useState<'overview' | 'import'>(() => w.route.section === 'import' ? 'import' : 'overview');
  React.useEffect(() => {
    setTab(w.route.section === 'import' ? 'import' : 'overview');
  }, [w.route.section]);
  const selectTab = (next: 'overview' | 'import') => {
    if (next === tab) return;
    guardChildLeave(() => {
      setTab(next);
      w.go('data-center', undefined, next === 'import' ? { section: 'import' } : {});
    });
  };

  const workspaceId = w.workspace?.id;
  const userId = w.session.user?.id;
  const scopeKey = `${w.session.sessionKey ?? ''}:${userId ?? ''}:${workspaceId ?? ''}`;
  const scopeEpochRef = React.useRef(0);
  const aliveRef = React.useRef(true);
  React.useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);
  const [localNoOpeningConfirmed, setLocalNoOpeningConfirmed] = React.useState(() => readNoOpeningBalanceConfirmed(workspaceId, userId));
  const [noOpeningSaving, setNoOpeningSaving] = React.useState(false);
  const noOpeningSavingRef = React.useRef(false);
  React.useEffect(() => {
    scopeEpochRef.current += 1;
    noOpeningSavingRef.current = false;
    setNoOpeningSaving(false);
  }, [scopeKey]);
  React.useEffect(() => {
    setLocalNoOpeningConfirmed(readNoOpeningBalanceConfirmed(workspaceId, userId));
    const storageKey = workspaceId ? noOpeningBalanceStorageKey(workspaceId, userId) : '';
    if (!storageKey || typeof window === 'undefined') return;
    const sync = () => setLocalNoOpeningConfirmed(readNoOpeningBalanceConfirmed(workspaceId, userId));
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === storageKey) sync();
    };
    window.addEventListener(NO_OPENING_BALANCE_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(NO_OPENING_BALANCE_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, [workspaceId, userId]);

  const hiddenKeysKey = JSON.stringify((w.workspace?.access?.hidden ?? []).map(section => section.key));
  const rowScoped = Array.isArray(w.workspace?.access?.manageableCustomerIds);
  const issueScope = React.useMemo<PlatformDataIssueScope>(
    () => ({ hidden: JSON.parse(hiddenKeysKey) as string[], rowScoped }),
    [hiddenKeysKey, rowScoped],
  );
  const issueScan = React.useMemo(
    () => w.state ? platformDataIssueScan(w.state, issueScope) : { issues: [], checks: [] },
    [w.state, issueScope],
  );
  const issues = issueScan.issues;
  const checked = issueScan.checks;
  const issueScopeKey = JSON.stringify([workspaceId ?? '', w.session.sessionKey ?? '', userId ?? '', hiddenKeysKey, rowScoped]);
  const [issuePage, setIssuePage] = React.useState(1);
  const issuePages = Math.max(1, Math.ceil(issues.length / ISSUE_PAGE_SIZE));
  const prevIssueScopeKeyRef = React.useRef(issueScopeKey);
  const currentIssuePage = prevIssueScopeKeyRef.current !== issueScopeKey ? 1 : Math.min(issuePage, issuePages);
  React.useEffect(() => {
    if (prevIssueScopeKeyRef.current !== issueScopeKey) {
      prevIssueScopeKeyRef.current = issueScopeKey;
      setIssuePage(1);
    } else if (issuePage > issuePages) {
      setIssuePage(issuePages);
    }
  }, [issueScopeKey, issuePage, issuePages]);
  const pagedIssues = React.useMemo(
    () => issues.slice((currentIssuePage - 1) * ISSUE_PAGE_SIZE, currentIssuePage * ISSUE_PAGE_SIZE),
    [issues, currentIssuePage],
  );
  const canReadCustomers = w.session.hasPermission('relations:read');
  const canReadSuppliers = w.session.hasPermission('suppliers:read');
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskDataText = React.useCallback((raw?: string | null) => {
    if (!raw) return '';
    return hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : raw;
  }, [hiddenNames]);
  const hiddenSections = new Set(issueScope.hidden ?? []);
  const rows = w.state ? [
    { id: 'orders', name: '订单', count: w.state.orders.length, view: 'orders', hidden: hiddenSections.has('orders') },
    { id: 'customers', name: '客户', count: w.state.customers.length, view: 'crm', hidden: hiddenSections.has('relations') },
    { id: 'invoices', name: '发票', count: w.state.invoices.length, view: 'invoices', hidden: hiddenSections.has('receivables') },
    { id: 'receipts', name: '到账流水', count: w.state.receipts.length, view: 'payment-vouchers', hidden: hiddenSections.has('receipts') },
    { id: 'products', name: '数字档案（产品）', count: w.state.market?.products?.length ?? 0, view: 'products', hidden: hiddenSections.has('products') },
    { id: 'suppliers', name: '供应商', count: w.state.market?.suppliers?.length ?? 0, view: 'suppliers', hidden: hiddenSections.has('suppliers') },
    { id: 'purchases', name: '采购合同', count: w.state.fulfillment?.purchases?.length ?? 0, view: 'procurement', hidden: hiddenSections.has('procurement') },
    { id: 'shipments', name: '出运', count: w.state.fulfillment?.shipments?.length ?? 0, view: 'shipments', hidden: hiddenSections.has('shipments') },
    { id: 'documents', name: '单据', count: w.state.fulfillment?.documents?.length ?? 0, view: 'document-center', hidden: hiddenSections.has('customs') },
    { id: 'files', name: '附件', count: w.state.files.length, view: '', hidden: false },
  ] : [];

  const visibleRecentEvents = React.useMemo(
    () =>
      visibleWorkspaceEvents(w.state?.events, {
        state: w.state,
        hiddenKeys: hiddenSections,
        canAccessView: w.session.canAccessView,
        hasPermission: perm => w.session.hasPermission(perm),
        hasRole: w.session.hasRole,
        platformOperator: w.session.user?.platformRole === 'platform_admin',
        platformCompany: Boolean(w.session.user?.platformCompany),
      }).slice(0, 30),
    [w.state, hiddenKeysKey, w.session],
  );
  const openingReceivableCount = (w.state?.invoices ?? []).filter(i => isOpeningInvoice(i)).length;
  const openingPayableCount = (w.state?.payables?.bills ?? []).filter(b => Boolean((b as { opening?: unknown }).opening)).length;
  const hasOpeningLedger = hasOpeningLedgerRecords(w.state);
  const serverNoOpening = w.state?.settings?.onboarding?.noOpeningBalance;
  const noOpeningConfirmed = typeof serverNoOpening === 'boolean' ? serverNoOpening : localNoOpeningConfirmed;
  const canConfirmNoOpening = w.workspace?.access
    ? (w.workspace.access.canManageCompany ?? w.workspace.access.role === 'owner')
    : (w.session.hasPermission('users:admin') || w.session.hasRole('owner', 'admin'));
  const importBusy = w.loading || w.saving || !!w.pending || !!w.pendingCreate || !w.state;

  const importSteps: Array<{ step: string; kind: MistImportKind; name: string; buttonLabel: string; count: number; hidden: boolean; canWrite: boolean; view: View; target?: Record<string, string | undefined> }> = [
    { step: '01', kind: 'customer', name: '客户', buttonLabel: '导入客户', count: w.state?.customers.length ?? 0, hidden: hiddenSections.has('relations'), canWrite: w.session.hasPermission(mistImportPermission('customer')), view: 'crm' as View },
    { step: '02', kind: 'supplier', name: '供应商', buttonLabel: '导入供应商', count: w.state?.market?.suppliers?.length ?? 0, hidden: hiddenSections.has('suppliers'), canWrite: w.session.hasPermission(mistImportPermission('supplier')), view: 'suppliers' as View },
    { step: '03', kind: 'product', name: '产品档案', buttonLabel: '导入产品档案', count: w.state?.market?.products?.length ?? 0, hidden: hiddenSections.has('products'), canWrite: w.session.hasPermission(mistImportPermission('product')), view: 'products' as View },
    { step: '04', kind: 'openingReceivable', name: '期初应收', buttonLabel: '导入期初应收', count: openingReceivableCount, hidden: hiddenSections.has('receivables'), canWrite: w.session.hasPermission(mistImportPermission('openingReceivable')), view: 'invoices' as View },
    { step: '05', kind: 'openingPayable', name: '期初应付', buttonLabel: '导入期初应付', count: openingPayableCount, hidden: hiddenSections.has('payables'), canWrite: w.session.hasPermission(mistImportPermission('openingPayable')), view: 'payment-vouchers' as View, target: { section: 'payables' } },
  ];

  const openingLedgerHidden = hiddenSections.has('receivables') || hiddenSections.has('receipts') || hiddenSections.has('payables');
  const openingLedgerIncomplete = !w.state || Boolean(issueScope.rowScoped) || openingLedgerHidden;
  const firstWritableImportKind = importSteps.find(step => step.canWrite)?.kind;
  const noOpeningDisabled = !workspaceId || !userId || openingLedgerIncomplete || hasOpeningLedger || !canConfirmNoOpening || noOpeningSaving || w.saving || !!w.pending || !!w.pendingCreate;
  const noOpeningGateRef = React.useRef({ workspaceId, userId, openingLedgerIncomplete, hasOpeningLedger, canConfirmNoOpening, saving: w.saving, pending: w.pending, pendingCreate: w.pendingCreate });
  React.useLayoutEffect(() => {
    noOpeningGateRef.current = { workspaceId, userId, openingLedgerIncomplete, hasOpeningLedger, canConfirmNoOpening, saving: w.saving, pending: w.pending, pendingCreate: w.pendingCreate };
  }, [workspaceId, userId, openingLedgerIncomplete, hasOpeningLedger, canConfirmNoOpening, w.saving, w.pending, w.pendingCreate]);
  const noOpeningDisabledReason = !w.state
    ? uiText('数据尚未读取')
    : hasOpeningLedger
      ? uiText('已有账款记录')
      : issueScope.rowScoped || openingLedgerHidden
        ? uiText('应收或应付数据当前不可见')
        : !canConfirmNoOpening
          ? uiText('需要公司管理员权限')
          : undefined;

  const toggleNoOpening = async (confirmed: boolean) => {
    const gate = noOpeningGateRef.current;
    if (!gate.workspaceId || !gate.userId || gate.openingLedgerIncomplete || gate.hasOpeningLedger || !gate.canConfirmNoOpening || noOpeningSavingRef.current || gate.saving || !!gate.pending || !!gate.pendingCreate) return;
    const boundEpoch = scopeEpochRef.current;
    noOpeningSavingRef.current = true;
    setNoOpeningSaving(true);
    const validRev = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
    const liveRev = validRev((w as { getLiveRevision?: () => number | undefined }).getLiveRevision?.());
    const propRev = validRev(w.workspace?.revision);
    const expectedRevision = liveRev !== undefined && propRev !== undefined ? Math.max(liveRev, propRev) : (liveRev ?? propRev);
    try {
      await w.run(
        { type: 'settings.update', payload: { onboarding: { noOpeningBalance: confirmed } } },
        expectedRevision !== undefined ? { expectedRevision } : undefined,
      );
      if (aliveRef.current && scopeEpochRef.current === boundEpoch) {
        writeNoOpeningBalanceConfirmed(gate.workspaceId, confirmed, gate.userId);
        setLocalNoOpeningConfirmed(confirmed);
        toast(uiText(confirmed ? '已确认无历史未结旧账' : '已取消无旧账确认'));
      }
    } catch (failure) {
      if (aliveRef.current && scopeEpochRef.current === boundEpoch) {
        const message = failure instanceof Error && failure.message ? failure.message : uiText('保存失败，请重试');
        toast(message, 'bad');
      }
    } finally {
      if (aliveRef.current && scopeEpochRef.current === boundEpoch) {
        noOpeningSavingRef.current = false;
        setNoOpeningSaving(false);
      }
    }
  };

  return <PageNavigationGuardContext.Provider value={registerChildGuard}><MistPage>
    <PageHeader
      title={uiText("数据中心")}
      actions={<>
        {tab !== 'import' && <Button variant="primary" icon={Upload} data-ai-guide="data-center.import" data-ai-guide-label={uiText("迁入与期初")} onClick={() => selectTab('import')}>{uiText("迁入与期初")}</Button>}
        <Button icon={RefreshCw} loading={w.loading} data-ai-guide="data-center.refresh" data-ai-guide-label={uiText("刷新数据")} onClick={() => void w.refresh()}>{uiText("刷新数据")}</Button>
      </>}
    />
    <PlatformErrorNotice />
    <Tabs<'overview' | 'import'>
      value={tab}
      onChange={selectTab}
      options={[
        { value: 'overview', label: '数据总览', guideKey: 'data-center.tab.overview', guideLabel: uiText('数据总览') },
        { value: 'import', label: '迁入与期初', guideKey: 'data-center.tab.import', guideLabel: uiText('迁入与期初') },
      ]}
    />
    {tab === 'import' ? <>
      <section className="mist-section">
        <Card>
          <CardHeader title={uiText("基础资料与期初账款一站式迁入")} />
          <DataTable
            ariaLabel={uiText('基础资料与期初账款一站式迁入')}
            rows={importSteps}
            rowKey={step => step.kind}
            columns={[
              { key: 'step', header: '顺序', width: '64px', render: step => <span style={{ whiteSpace: 'nowrap' }}><Mono preserve>{step.step}</Mono></span> },
              { key: 'name', header: '导入项', render: step => uiText(step.name) },
              { key: 'count', header: '已建记录', align: 'right', width: '96px', render: step => step.hidden ? <span className="mist-note">—</span> : step.count },
              {
                key: 'action',
                header: '操作',
                align: 'right',
                render: step => <div className="mist-row" style={{ gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                  {step.canWrite || w.saving
                    ? step.kind === firstWritableImportKind
                      ? <span style={{ display: 'inline-flex' }} data-ai-guide={`data-center.import.${step.kind}`} data-ai-guide-label={uiText(step.buttonLabel)} data-ai-guide-kind="button" data-disabled={importBusy || undefined}>
                          <span style={{ display: 'inline-flex' }} data-ai-guide="data-center.import" data-ai-guide-label={uiText(step.buttonLabel)} data-ai-guide-kind="button" data-disabled={importBusy || undefined}>
                            <BaseDataImportButton kind={step.kind} label={uiText(step.buttonLabel)} disabled={importBusy} />
                          </span>
                        </span>
                      : <span style={{ display: 'inline-flex' }} data-ai-guide={`data-center.import.${step.kind}`} data-ai-guide-label={uiText(step.buttonLabel)} data-ai-guide-kind="button" data-disabled={importBusy || undefined}><BaseDataImportButton kind={step.kind} label={uiText(step.buttonLabel)} disabled={importBusy} /></span>
                    : <span className="mist-note">{uiText("无写入权限")}</span>}
                  {!step.hidden && w.session.canAccessView?.(step.view) && <Button variant="quiet" size="sm" onClick={() => w.go(step.view, undefined, step.target)}>{uiText("查看")}<ArrowRight size={14} /></Button>}
                </div>,
              },
            ]}
          />
        </Card>
      </section>
      <section className="mist-section">
        <Card>
          <CardHeader
            title={uiText("期初旧账确认")}
            tools={hasOpeningLedger
              ? <Pill tone="ok">{uiText("已有账款记录")}</Pill>
              : noOpeningConfirmed
                ? <Pill tone="ok">{uiText("已确认无旧账")}</Pill>
                : <Pill tone="neutral">{uiText("待确认")}</Pill>}
          />
          <CardBody>
            <div className="mist-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
              <span
                style={{ display: 'inline-flex' }}
                data-ai-guide="data-center.no-opening"
                data-ai-guide-label={uiText("本公司无历史未结旧账")}
                data-ai-guide-kind="button"
                data-disabled={noOpeningDisabled || undefined}
                data-ai-guide-disabled-reason={noOpeningDisabledReason}
              >
                <Switch
                  checked={noOpeningConfirmed}
                  disabled={noOpeningDisabled}
                  label={uiText("本公司无历史未结旧账")}
                  onChange={toggleNoOpening}
                />
              </span>
              {(openingLedgerHidden || issueScope.rowScoped) && !hasOpeningLedger && w.state && <span className="mist-note">{uiText("应收或应付数据当前不可见")}</span>}
              {!(openingLedgerHidden || issueScope.rowScoped) && !canConfirmNoOpening && !hasOpeningLedger && w.state && <span className="mist-note">{uiText("需要公司管理员权限")}</span>}
              {noOpeningConfirmed && !hasOpeningLedger && <Button variant="quiet" size="sm" onClick={() => w.go('cockpit')}>{uiText("返回工作台")}</Button>}
            </div>
          </CardBody>
        </Card>
      </section>
    </> : <>
      <StatGrid cols={3}>
        <StatCard
          icon={Building2}
          label={uiText("本公司")}
          value={<span style={{ fontSize: 'clamp(16px, 8cqi, 22px)', lineHeight: 1.25, fontWeight: 300, overflowWrap: 'anywhere', wordBreak: 'break-word', minWidth: 0 }}>{w.workspace?.name ?? '—'}</span>}
        />
        <StatCard icon={Database} label={uiText("数据版本")} value={w.workspace?.revision ?? '—'} />
        <StatCard icon={ShieldCheck} label={uiText("关联问题")} value={w.state ? issues.length : '—'} />
      </StatGrid>
      <section className="mist-section mist-grid">
        <Card className="mist-col-6">
          <CardHeader title={uiText("业务数据")} tools={rowScoped ? <Pill tone="neutral">{uiText('仅当前可见范围')}</Pill> : undefined} />
          <DataTable loading={w.loading} ariaLabel={uiText('业务数据')} minWidth={400} rows={rows} rowKey={r => r.id} columns={[{ key: 'name', header: '对象', width: 'minmax(120px, 1fr)', render: r => uiText(r.name) }, { key: 'count', header: '记录数', align: 'right', width: '96px', render: r => r.hidden ? <span className="mist-note">—</span> : <span className="mist-num">{r.count}</span> }, { key: 'view', header: '来源', align: 'right', width: '104px', render: r => !r.hidden && r.view && w.session.canAccessView?.(r.view as View) ? <Button variant="quiet" size="sm" onClick={() => w.go(r.view)}>{uiText("查看")}<ArrowRight size={14} /></Button> : null }]} />
        </Card>
        <Card className="mist-col-6">
          <CardHeader title={uiText("关联完整性")} tools={<Button size="sm" icon={Download} data-ai-guide="data-center.export-issues" data-ai-guide-label={uiText("导出问题清单")} disabled={!issues.length} title={!issues.length ? uiText('当前无关联问题可导出') : undefined} onClick={() => downloadModuleCsv(sanitizeExportFilename(`${uiText('数据关联问题')}-${w.workspace?.revision ?? ''}.csv`, `${uiText('数据关联问题')}.csv`), ['对象', '标识', '问题'].map(uiText), issues.map(r => [uiText(r.kind), maskDataText(r.code), maskDataText(uiText(r.detail))]))}>{uiText('导出问题清单')}</Button>} />
          <DataTable loading={w.loading} ariaLabel={uiText('关联完整性')} minWidth={480} rows={pagedIssues} rowKey={r => r.id} columns={[{ key: 'kind', header: '对象', width: 'minmax(96px, 0.7fr)', render: r => uiText(r.kind) }, { key: 'code', header: '标识', width: 'minmax(112px, 0.9fr)', render: r => <Mono preserve>{maskDataText(r.code)}</Mono> }, { key: 'detail', header: '问题', width: 'minmax(180px, 1.4fr)', render: r => maskDataText(uiText(r.detail)) }]} empty={w.state ? <EmptyState title={ui`已检查 ${checked.length} 类关联，未发现问题`} preserveTitle description={checked.map(c => uiText(c)).join(locale === 'en-US' ? ', ' : '、')} preserveDescription compact /> : <EmptyState title={uiText(w.loading ? '正在读取数据' : '数据尚未读取')} compact />} />
          {issuePages > 1 && <div className="mist-tfoot"><span>{uiText('共 ')}{issues.length}{uiText(' 条')}</span><Pagination page={currentIssuePage} pages={issuePages} onChange={setIssuePage} /></div>}
        </Card>
      </section>
      <section className="mist-section">
        <Card>
          <CardHeader title={uiText("最近业务记录")} />
          <DataTable loading={w.loading} ariaLabel={uiText('最近业务记录')} minWidth={560} rows={visibleRecentEvents} rowKey={r => r.id} columns={[{ key: 'time', header: '时间', width: '148px', render: r => businessWhen(r.at) }, { key: 'actor', header: '操作人', width: 'minmax(96px, 0.5fr)', render: r => <span>{r.actor}</span> }, { key: 'text', header: '事实', width: 'minmax(240px, 2fr)', render: r => <span>{r.text}</span> }]} empty={<EmptyState title={uiText("尚无业务记录")} description={uiText("完成业务操作后显示。")} compact />} />
        </Card>
      </section>
    </>}
  </MistPage></PageNavigationGuardContext.Provider>;
}
