import React from 'react';
import { ArrowRight, Building2, Database, Download, RefreshCw, ShieldCheck } from 'lucide-react';
import { uiText } from '../../../../../services/interfaceLanguage';
import { Button, Card, CardHeader, DataTable, EmptyState, MistPage, Mono, PageHeader, StatCard, StatGrid } from '../../../../../components/mist';
import { isOpeningInvoice, mistInvoiceCustomerId } from '../../../../../server/src/shared/mistOpeningBalance';
import { isDomesticShipment } from '../../../../../server/src/shared/mistDomesticTrade';
import type { useMistWorkspace } from '../../runtime/workspace';
import { businessWhen } from './pageKit';
import { downloadModuleCsv } from './ModuleWorkbench';
import { PlatformErrorNotice, usePlatform } from './platformShared';

/** 关联完整性检查的可见范围：目标集合被读权限隐藏或按行级范围裁剪时不出判定，避免把「不可见」报成「不存在」。 */
export type PlatformDataIssueScope = { hidden?: readonly string[]; rowScoped?: boolean };

function platformDataIssueScan(state: NonNullable<ReturnType<typeof useMistWorkspace>['state']>, scope?: PlatformDataIssueScope) {
  const issues: Array<{ id: string; kind: string; code: string; detail: string }> = [];
  for (const l of state.orderLines) if (!state.orders.some(o => o.id === l.orderId)) issues.push({ id: 'line:' + l.id, kind: '订单条目', code: l.style || l.name, detail: '关联订单不可见或不存在' });
  for (const i of state.invoices) if (!isOpeningInvoice(i) && !state.orders.some(o => o.id === i.orderId)) issues.push({ id: 'invoice:' + i.id, kind: '发票', code: i.code, detail: '关联订单不可见或不存在' });
  for (const a of state.allocations) if (!state.invoices.some(i => i.id === a.invoiceId) || !state.receipts.some(r => r.id === a.receiptId)) issues.push({ id: 'allocation:' + a.id, kind: '核销明细', code: a.id, detail: '关联发票或到账流水不可见或不存在' });
  // fin57：采购无关联订单、离港出运无有效 CI、到账未归属公司账户（已登记账户时）。
  for (const p of state.fulfillment?.purchases ?? []) if (p.state !== 'cancelled' && !state.orders.some(o => o.id === p.orderId)) issues.push({ id: 'purchase:' + p.id, kind: '采购合同', code: p.code, detail: '关联订单不可见或不存在' });
  for (const x of state.fulfillment?.shipments ?? []) if (x.state === 'departed' && !isDomesticShipment(state, x) && !(state.fulfillment?.documents ?? []).some(d => d.shipmentId === x.id && d.type === 'CI' && d.status === 'issued')) issues.push({ id: 'shipment:' + x.id, kind: '出运', code: x.code, detail: '已离港但没有有效的 CI' });
  if ((state.bankAccounts ?? []).length) for (const r of state.receipts) if (!r.accountId) issues.push({ id: 'receipt:' + r.id, kind: '到账流水', code: r.code, detail: '未归属公司银行账户' });
  // 扩展关系：目标集合可能因读权限或行级范围不可见，只在目标确定可见时判定。客户与供应商档案全公司共享，不受行级范围裁剪。
  const hidden = new Set(scope?.hidden ?? []), visible = (key: string) => !hidden.has(key), whole = scope?.rowScoped !== true, checks: string[] = ['订单条目→订单', '发票→订单', '核销明细→发票/到账', '采购合同→订单', '出运→CI', '到账流水→公司账户'];
  const purchases = state.fulfillment?.purchases ?? [], shipments = state.fulfillment?.shipments ?? [], documents = state.fulfillment?.documents ?? [], productions = state.productions ?? [], customers = state.customers ?? [], suppliers = state.market?.suppliers ?? [];
  if (whole && visible('orders')) { checks.push('生产→订单'); for (const job of productions) if (!state.orders.some(o => o.id === job.orderId)) issues.push({ id: 'production-order:' + job.id, kind: '生产', code: job.code, detail: '关联订单不可见或不存在' }); }
  if (whole && visible('procurement')) { checks.push('生产→采购合同'); for (const job of productions) if (job.sourcePurchaseId && !purchases.some(p => p.id === job.sourcePurchaseId)) issues.push({ id: 'production-purchase:' + job.id, kind: '生产', code: job.code, detail: '关联采购合同不可见或不存在' }); }
  if (whole && visible('shipments')) { checks.push('单据→出运'); for (const d of documents) if (!shipments.some(x => x.id === d.shipmentId)) issues.push({ id: 'document:' + d.id, kind: '单据', code: d.number || d.title, detail: '关联出运不可见或不存在' }); }
  if (visible('relations')) { checks.push('订单→客户'); for (const o of state.orders) if (o.customerId && !customers.some(c => c.id === o.customerId)) issues.push({ id: 'order-customer:' + o.id, kind: '订单', code: o.code, detail: '关联客户不可见或不存在' }); }
  if (visible('suppliers')) { checks.push('采购合同→供应商'); for (const p of purchases) if (p.state !== 'cancelled' && p.supplierId && !suppliers.some(s => s.id === p.supplierId)) issues.push({ id: 'purchase-supplier:' + p.id, kind: '采购合同', code: p.code, detail: '关联供应商不可见或不存在' }); }
  if (visible('relations')) { checks.push('发票→客户'); for (const i of state.invoices) { const customerId = mistInvoiceCustomerId(state, i); if (customerId && !customers.some(c => c.id === customerId)) issues.push({ id: 'invoice-customer:' + i.id, kind: '发票', code: i.code, detail: '关联客户不可见或不存在' }); } }
  if (whole && visible('orders') && visible('products') && visible('production')) { checks.push('质检任务→来源对象'); for (const t of state.fulfillment?.qcTasks ?? []) { const s = t.source, missing = s.kind === 'version' ? !state.devs.some(d => d.id === s.devId) || !state.versions.some(v => v.id === s.versionId && v.devId === s.devId) : !state.orders.some(o => o.id === s.orderId) || !state.orderLines.some(l => l.id === s.lineId && l.orderId === s.orderId) || (!!s.productionId && !productions.some(p => p.id === s.productionId)); if (missing) issues.push({ id: 'qc-source:' + t.id, kind: '质检任务', code: t.code, detail: '关联来源对象不可见或不存在' }); } }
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
  const w = usePlatform(), issueScope: PlatformDataIssueScope = { hidden: (w.workspace?.access?.hidden ?? []).map(section => section.key), rowScoped: Array.isArray(w.workspace?.access?.manageableCustomerIds) }, issues = w.state ? platformDataIssues(w.state, issueScope) : [], checked = w.state ? platformDataIssueChecks(w.state, issueScope) : [];
  const rows = w.state ? [
    { id: 'orders', name: '订单', count: w.state.orders.length, view: 'orders' },
    { id: 'customers', name: '客户', count: w.state.customers.length, view: 'crm' },
    { id: 'invoices', name: '发票', count: w.state.invoices.length, view: 'invoices' },
    { id: 'receipts', name: '到账流水', count: w.state.receipts.length, view: 'payment-vouchers' },
    { id: 'products', name: '数字档案（产品）', count: w.state.market?.products?.length ?? 0, view: 'products' },
    { id: 'suppliers', name: '供应商', count: w.state.market?.suppliers?.length ?? 0, view: 'suppliers' },
    { id: 'purchases', name: '采购合同', count: w.state.fulfillment?.purchases?.length ?? 0, view: 'procurement' },
    { id: 'shipments', name: '出运', count: w.state.fulfillment?.shipments?.length ?? 0, view: 'shipments' },
    { id: 'documents', name: '单据', count: w.state.fulfillment?.documents?.length ?? 0, view: 'document-center' },
    { id: 'files', name: '附件', count: w.state.files.length, view: '' },
  ] : [];
  return <MistPage>
    <PageHeader title={uiText("数据中心")} actions={<Button icon={RefreshCw} loading={w.loading} onClick={() => void w.refresh()}>{uiText("刷新数据")}</Button>} />
    <PlatformErrorNotice />
    <StatGrid>
      <StatCard icon={Building2} label={uiText("本公司")} value={w.workspace?.name ?? '—'} />
      <StatCard icon={Database} label={uiText("数据版本")} value={w.workspace?.revision ?? '—'} />
      <StatCard icon={ShieldCheck} label={uiText("关联问题")} value={issues.length} />
    </StatGrid>
    <section className="mist-section mist-grid">
      <Card className="mist-col-6">
        <CardHeader title={uiText("业务数据")} tools={<Button size="sm" icon={Download} disabled={!issues.length} onClick={() => downloadModuleCsv(`数据关联问题-${w.workspace?.revision ?? ''}.csv`, ['对象', '标识', '问题'], issues.map(r => [r.kind, r.code, r.detail]))}>{uiText('导出问题清单')}</Button>} />
        <DataTable ariaLabel={uiText('业务数据')} rows={rows} rowKey={r => r.id} columns={[{ key: 'name', header: '对象', render: r => r.name }, { key: 'count', header: '记录数', align: 'right', render: r => r.count }, { key: 'view', header: '来源', render: r => r.view ? <Button variant="quiet" onClick={() => w.go(r.view)}>{uiText("查看")}<ArrowRight size={14} /></Button> : null }]} />
      </Card>
      <Card className="mist-col-6">
        <CardHeader title={uiText("关联完整性")} />
        <DataTable ariaLabel={uiText('关联完整性')} rows={issues} rowKey={r => r.id} columns={[{ key: 'kind', header: '对象', render: r => r.kind }, { key: 'code', header: '标识', render: r => <Mono>{r.code}</Mono> }, { key: 'detail', header: '问题', render: r => r.detail }]} empty={<EmptyState title={uiText(`已检查 ${checked.length} 类关联，未发现问题`)} description={uiText(checked.join('、'))} compact />} />
      </Card>
    </section>
    <section className="mist-section">
      <Card>
        <CardHeader title={uiText("最近业务记录")} />
        <DataTable ariaLabel={uiText('最近业务记录')} rows={(w.state?.events ?? []).slice(0, 30)} rowKey={r => r.id} columns={[{ key: 'time', header: '时间', render: r => businessWhen(r.at) }, { key: 'actor', header: '操作人', render: r => r.actor }, { key: 'text', header: '事实', render: r => r.text }]} empty={<EmptyState title={uiText("尚无业务记录")} description={uiText("完成业务操作后显示。")} compact />} />
      </Card>
    </section>
  </MistPage>;
}
