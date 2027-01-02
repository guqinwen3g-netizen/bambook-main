import {GarmentMaterialRows} from '../GarmentMaterials';
import { activeCustomers } from '../../runtime/activeCustomers';
import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import React from 'react';
import { FlaskConical, Plus, ShoppingCart, Trash2, FileText } from 'lucide-react';
import { View } from '../../../../../types';
import { Banner, Button, CardHeader, DataTable, Dialog, EmptyState, Field, KeyValue, Mono, Pill, Select, TextInput, type Column } from '../../../../../components/mist';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { usePrivateImageResource } from '../../runtime/usePrivateImage';
import { useNav } from '../../nav';
import { businessNow, safeBusinessDate } from '../../runtime/businessClock';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { PRODUCT_SPEC_FIELDS, type MarketProduct, type MarketQuotation, type MarketState } from '../../../../../server/src/shared/mistMarket';
import { developmentInitiator } from '../../../../../server/src/shared/mistDevelopmentDomain';
import { relationHoldReason, supplierRelationArchivedReason } from '../../../../../server/src/shared/mistRelationHold';
import type { MistCommand } from '../../../../../server/src/shared/mistWorkspace';
import { productionSupplierUnavailableReason, supplierBusinessDay, supplierStatusOn } from '../../../../../server/src/shared/mistSupplierStatus';
import { ModuleEditorDialog, moduleFileIds, type ModuleEditorSpec } from './ModuleWorkbench';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { useUnsavedGuard } from './useUnsavedGuard';

import {TrimCatalogDetails} from './TrimCatalogDetails';
import {FileName} from '../../runtime/files';
import { isRevisionConflictError, useRevisionLock, validRevision, type RevisionLockSnapshot as LockSnapshot } from './useRevisionLock';
import { isOrderWritableInScope } from './PricingPage';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

export function buildWritableProductCustomerSet(
  state: ReturnType<typeof useMistWorkspace>['state'],
  access: NonNullable<ReturnType<typeof useMistWorkspace>['workspace']>['access'],
  meId: string,
  opts?: { forCustomerCodes?: boolean },
): Set<string> | null {
  const rawManageable = access?.manageableCustomerIds;
  if (!Array.isArray(rawManageable)) return null;
  const baseIds = new Set(rawManageable);
  const rawTeamViews = access?.teamViews as unknown;
  const flatTeamViews: Array<{ kind: string; id: string }> = Array.isArray(rawTeamViews)
    ? (rawTeamViews as Array<{ kind: string; id: string }>)
    : rawTeamViews && typeof rawTeamViews === 'object'
      ? Object.values(rawTeamViews as Record<string, Array<{ kind: string; id: string }>>).flatMap(refs => (Array.isArray(refs) ? refs : []))
      : [];
  const teamViewSet = new Set(flatTeamViews.map(v => `${v.kind}:${v.id}`));
  for (const v of flatTeamViews) {
    if (v.kind === 'customer' && v.id) baseIds.add(v.id);
  }
  const ids = new Set(baseIds);
  if (!state) return ids;
  const opps = state.crm?.opportunities ?? [];
  const writableOpps = opps.filter(o =>
    Boolean(meId && o.ownerId === meId)
    || teamViewSet.has(`opportunity:${o.id}`)
    || Boolean(o.customerId && baseIds.has(o.customerId)),
  );
  for (const o of writableOpps) {
    if (o.customerId) ids.add(o.customerId);
  }
  const writableDevIds = new Set<string>();
  for (const d of state.devs ?? []) {
    const devWritable = Boolean(meId && d.ownerId === meId)
      || teamViewSet.has(`development:${d.id}`)
      || Boolean(d.customerId && baseIds.has(d.customerId))
      || writableOpps.some(o => (o.devIds ?? []).includes(d.id));
    if (devWritable) {
      writableDevIds.add(d.id);
      if (!opts?.forCustomerCodes && d.customerId) ids.add(d.customerId);
    }
  }
  for (const o of state.orders ?? []) {
    if (!o.customerId) continue;
    if (opts?.forCustomerCodes && o.governance && o.governance.status !== 'approved') continue;
    if (isOrderWritableInScope(o, state, access, meId)) {
      ids.add(o.customerId);
    }
  }
  const market = (state as (typeof state & { market?: MarketState }))?.market;
  const quotations = market?.quotations ?? [];
  const writableQuoteIds = new Set<string>();
  for (const q of quotations) {
    const directWritable = teamViewSet.has(`quotation:${q.id}`)
      || Boolean(q.customerId && baseIds.has(q.customerId))
      || writableOpps.some(o => (o.quotationIds ?? []).includes(q.id))
      || Boolean(q.lines?.some(l => l.sourceDevId && !l.productId && writableDevIds.has(l.sourceDevId)));
    if (directWritable) writableQuoteIds.add(q.id);
  }
  let addedQuote = true;
  while (addedQuote) {
    addedQuote = false;
    for (const q of quotations) {
      if (!writableQuoteIds.has(q.id) && q.previousId && writableQuoteIds.has(q.previousId)) {
        writableQuoteIds.add(q.id);
        addedQuote = true;
      }
    }
  }
  for (const q of quotations) {
    if (!q.customerId || !writableQuoteIds.has(q.id)) continue;
    if (opts?.forCustomerCodes && q.approval?.status !== 'approved') continue;
    ids.add(q.customerId);
  }
  return ids;
}


export const PRODUCT_CATEGORY_LABEL: Record<MarketProduct['category'], string> = { fabric: '面料', garment: '成衣', trimming: '辅料' };
export const PRODUCT_COMPACT_LABEL_EN: Record<MarketProduct['category'], string> = { fabric: 'FAB', garment: 'GMT', trimming: 'TRM' };
export function productThumbFallback(category: MarketProduct['category'], locale: string) {
  const compact = locale === 'en-US';
  return { compact, label: compact ? PRODUCT_COMPACT_LABEL_EN[category] : PRODUCT_CATEGORY_LABEL[category] };
}

/** 列表与卡片用的关键规格摘要；只拼接已登记的值，不推断。 */
export function productSpecSummary(p: MarketProduct): string {
  const parts = PRODUCT_SPEC_FIELDS[p.category].map(f => { const v = p.specs?.[f.key]; return v ? (f.unit ? `${v} ${f.unit}` : v) : ''; }).filter(Boolean).slice(0, 3);
  return parts.join(' · ') || p.specification || '规格未登记';
}
/** 参考价按产品自身币种与计价单位展示，从不跨行合计。 */
export function productPriceText(p: MarketProduct): string { return p.refPrice ? `${p.currency} ${p.refPrice} / ${uiText(p.unit)}` : ui`参考价未登记 · ${uiText(p.unit)}`; }

type Reference = { key: string; kind: '报价' | '订单'; code: string; date: string; status: string; basis: string; open?: () => void };
const QUOTE_STATUS: Record<MarketQuotation['status'], string> = { Draft: '草稿', Sent: '已线下交付', Accepted: '客户已接受', Rejected: '客户未接受', Expired: '已过期', Voided: '已作废' };

export function productReferences(
  product: MarketProduct,
  market: MarketState,
  orders: Array<{ id: string; code: string; createdAt: string; state: string }>,
  orderLines: Array<{ orderId: string; style: string }>,
  go: (view: string, id?: string) => void,
  access?: { canOpenQuotations?: boolean; canOpenOrders?: boolean },
): Reference[] {
  const canOpenQuotes = access?.canOpenQuotations ?? true;
  const canOpenOrders = access?.canOpenOrders ?? true;
  const refs: Reference[] = [];
  const quoted = market.quotations.filter(q => q.lines.some(l => l.productId === product.id));
  for (const q of quoted) refs.push({ key: 'q-' + q.id, kind: '报价', code: q.code, date: safeBusinessDate(q.updatedAt), status: QUOTE_STATUS[q.status], basis: '报价行引用本档案', ...(canOpenQuotes ? { open: () => go('quotations', q.id) } : {}) });
  const seen = new Set<string>();
  for (const q of quoted) { const o = q.convertedOrderId ? orders.find(x => x.id === q.convertedOrderId) : undefined; if (o && !seen.has(o.id)) { seen.add(o.id); refs.push({ key: 'o-' + o.id, kind: '订单', code: o.code, date: safeBusinessDate(o.createdAt), status: o.state, basis: '由引用报价转单', ...(canOpenOrders ? { open: () => go('orders/detail', o.id) } : {}) }); } }
  const sku = product.sku.trim().toLowerCase();
  for (const o of orders) if (!seen.has(o.id) && sku && orderLines.some(l => l.orderId === o.id && l.style.trim().toLowerCase() === sku)) { seen.add(o.id); refs.push({ key: 'o-' + o.id, kind: '订单', code: o.code, date: safeBusinessDate(o.createdAt), status: o.state, basis: '按款号匹配，请核对', ...(canOpenOrders ? { open: () => go('orders/detail', o.id) } : {}) }); }
  return refs.sort((a, b) => b.date.localeCompare(a.date));
}

/** Preview resolution can run while the provider is switching identities; never fetch a stale URL or throw from render. */
/** Preview: the first image is the product's primary (cut-out) image; later images are supplementary. */
export function useProductImage(product: MarketProduct, mode: 'cutout-thumb' | 'cutout-display' = 'cutout-thumb', selectedId?: string) {
  const w = useMistWorkspace();
  const images = (product.fileIds ?? []).map(id => w.state?.files?.find(f => f.id === id && f.mimeType.startsWith('image/'))).filter((f): f is NonNullable<typeof f> => !!f);
  const file = images.find(f => f.id === selectedId) ?? images[0];
  let path: string | undefined;
  // 只有第一张图（主图）请求抠图；背面、细节等补充图使用同尺寸普通预览。
  const effective = file && file.id !== images[0]?.id ? (mode === 'cutout-thumb' ? 'thumb' : 'display') : mode;
  if (file && !w.loading) {
    try { path = w.fileUrl(file) + '?preview=' + effective; } catch { /* A changing workspace cannot expose its prior attachment. */ }
  }
  const image = usePrivateImageResource(path, w.workspace?.id ?? '');
  return { file, ...image, images };
}
/** 列表缩略图：只使用已上传的图片附件，没有图片时显示类别字样。 */
export function ProductThumb({ product }: { product: MarketProduct }) {
  const locale = useInterfaceLanguage();
  const { src } = useProductImage(product);
  const { compact, label } = productThumbFallback(product.category, locale);
  return <span className="mist-product-thumb" data-category={product.category} data-compact-label={!src && compact ? '' : undefined} title={uiText(PRODUCT_CATEGORY_LABEL[product.category])} aria-label={!src ? uiText(PRODUCT_CATEGORY_LABEL[product.category] + '暂无图片') : undefined}>{src ? <img src={src} alt="" /> : label}</span>;
}

function productSaveInput(row: MarketProduct) { const { id, createdAt, updatedAt, status, costMasked: _costMasked, supplierMasked: _supplierMasked, ...input } = row; return input; }

/** 数字档案详情：规格、客户编码表、来源链、引用记录与后续动作。放在同一张详情卡内。 */
export function ProductProfile({ product }: { product: MarketProduct }) {
  useInterfaceLanguage();
  const w = useMistWorkspace(), session = useMistSession(), { go } = useNav();
  const market = (w.state as (typeof w.state & { market?: MarketState }) | null)?.market;
  const canWrite = session.hasPermission('products:write') && product.status === 'active';
  const writeLocked = w.saving || !!w.pending || !!w.pendingCreate;
  const [editing, setEditing] = React.useState(false);
  const [editingSnap, setEditingSnap] = React.useState<LockSnapshot | null>(null);
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const canReadCustomers = session.hasPermission('relations:read');
  const hiddenCounterpartyNames = React.useMemo(
    () => (w.state ? collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskText = (raw: string | null | undefined) => (raw ? replaceHiddenCounterpartyNames(raw, hiddenCounterpartyNames) : '');
  const scopeKey = `${w.workspace?.id ?? ''}\0${session.sessionKey || ''}\0${session.user?.id || ''}`;
  const readLiveProductRevision = React.useCallback(() => {
    const g = validRevision(w.getLiveRevision?.());
    const p = validRevision(w.workspace?.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  }, [w.getLiveRevision, w.workspace?.revision]);
  const revLock = useRevisionLock(scopeKey, w.workspace?.revision, () => {
    setEditing(false);
    setEditingSnap(null);
  }, readLiveProductRevision);
  React.useLayoutEffect(() => {
    setEditing(false);
    setEditingSnap(null);
  }, [product.id]);
  const specFields = PRODUCT_SPEC_FIELDS[product.category];
  const dev = w.state?.devs.find(d => d.id === product.sourceDevId), version = w.state?.versions.find(v => v.id === product.sourceVersionId);
  const canOpenView = (view: View) => !session.canAccessView || session.canAccessView(view);
  const refs = market && w.state ? productReferences(product, market, w.state.orders, w.state.orderLines, go, { canOpenQuotations: canOpenView(View.Quotations), canOpenOrders: canOpenView(View.Orders) }) : [];
  const canDevelop = session.hasPermission('products:write') && canOpenView(View.Development);
  const canOrder = session.hasPermission('orders:write') && canOpenView(View.Orders);
  const canQuote = session.hasPermission('quotations:write') && canOpenView(View.Quotations);
  const canProcure = session.hasPermission('procurement:write') && canOpenView(View.Procurement);
  const archived = product.status === 'archived';
  const refColumns: Column<Reference>[] = [
    { key: 'kind', header: '类型', width: '64px', render: r => <Pill tone={r.kind === '订单' ? 'accent' : 'neutral'}>{r.kind}</Pill> },
    { key: 'code', header: '单号', width: 'minmax(120px,1fr)', render: r => <Mono preserve>{r.code}</Mono> },
    { key: 'status', header: '状态', width: '96px', render: r => r.status },
    { key: 'basis', header: '依据', width: 'minmax(120px,1fr)', render: r => <span className="mist-product-basis">{maskText(r.basis)}</span> },
    { key: 'date', header: '日期', width: '96px', render: r => r.date },
  ];
  return <div className="mist-col mist-product-profile">
    <section className="mist-product-section" aria-label={uiText("规格参数")}>
      <CardHeader title={ui`${uiText(PRODUCT_CATEGORY_LABEL[product.category])}规格`} />
      <KeyValue items={[...specFields.map(f => ({ label: f.label, value: product.specs?.[f.key] ? `${maskText(product.specs[f.key])}${f.unit ? ' ' + uiUnit(f.unit) : ''}` : uiText('未登记') })), { label: '计价单位 / 参考价', value: productPriceText(product) }]} />
      {product.category === 'fabric' && product.unit === '件' && <Banner tone="warn" title={uiText("面料计价单位为“件”")}>{uiText("请核对是否应按米、码或公斤计价。")}</Banner>}
    </section>
    {product.category==='garment'&&!!product.materialUses?.length&&<section className="mist-product-section"><CardHeader title={uiText('归档用料')}/><GarmentMaterialRows rows={product.materialUses}/></section>}
    {product.category==='trimming'&&<TrimCatalogDetails key={`trim:${product.id}`} product={product}/>}
    <section className="mist-product-section" aria-label={uiText("客户编码表")}>
      <CardHeader title={uiText("客户编码表")} tools={canWrite ? <Button size="sm" disabled={writeLocked || !canReadCustomers} onClick={() => { if (!canReadCustomers) return; setEditingSnap(revLock.capture()); setEditing(true); }}>{uiText("编辑")}</Button> : undefined} />
      {product.customerCodes?.length ? <KeyValue items={product.customerCodes.map(c => ({ label: !canReadCustomers ? uiText('已隐藏') : (w.state?.customers.find(x => x.id === c.customerId)?.name || uiText('客户已不存在')), value: !canReadCustomers ? uiText('已隐藏') : c.code, mono: canReadCustomers }))} /> : <EmptyState compact title={uiText("未登记客户编码")} />}
    </section>
    <ProductSources key={`sources:${product.id}`} product={product} canWrite={canWrite} revLock={revLock} scopeKey={scopeKey} />
    <section className="mist-product-section" aria-label={uiText("来源链")}>
      <CardHeader title={uiText("来源链")} />
      {product.sourceVersionId ? <ol className="mist-product-chain">
        <li><span>{uiText("开发案")}</span><strong>{dev ? <Mono preserve>{dev.code}</Mono> : '开发案已不存在'}</strong>{dev && <small>{maskText(dev.name)}</small>}</li>
        <li><span>{uiText("准确版本")}</span><strong>{uiText(version ? maskText(version.label) : '版本已不存在')}</strong>{version && <small>{canReadSuppliers ? maskText(version.factory) : uiText('已隐藏')}</small>}</li>
        <li><span>{uiText("QC 结论")}</span><strong>{uiText(version?.qc ? ({ pass: '通过', conditional: '有保留通过 · 需关注', reject: '不通过' } as const)[version.qc.result] : '无记录')}</strong>{version?.qc && <small>{version.qc.reviewer} · {maskText(version.qc.report)}</small>}{version?.qc?.result === 'conditional' && <small>{uiText("QC 意见：")}{maskText(version.qc.opinion) || '见 QC 报告'}</small>}</li>
        <li><span>{uiText("数字档案")}</span><strong><Mono preserve>{product.sku}</Mono></strong><small>{safeBusinessDate(product.createdAt)}{uiText(" 建档")}</small></li>
      </ol> : <EmptyState compact title={uiText("手工建档")} />}
    </section>
    <section className="mist-product-section" aria-label={uiText("引用记录")}>
      <CardHeader title={uiText("引用记录")} sub={refs.length ? ui`${refs.length} 条` : undefined} />
      {refs.length ? <DataTable ariaLabel={uiText("产品引用记录")} rows={refs} rowKey={r => r.key} columns={refColumns} onRowClick={r => r.open?.()} density="compact" /> : <EmptyState compact title={uiText("暂无报价或订单引用")} />}
    </section>
    <div className="mist-row mist-product-actions">
      {product.category === 'trimming' && <>
        {/* ord12 / mar55：辅料按成衣订单采购（采购内容为辅料），打样向辅料供应商询价。 */}
        <Button icon={ShoppingCart} disabled={archived || !canProcure} title={uiText(!canProcure ? '需要采购编辑权限' : archived ? '归档产品须先恢复' : undefined)} data-ai-sensitive="false" onClick={() => go('procurement', undefined, { section: 'trim:' + product.id })}>{uiText('采购下单')}</Button>
        <Button icon={FlaskConical} disabled={archived || !canProcure || !product.supplierId} title={uiText(!canProcure ? '需要采购编辑权限' : !product.supplierId ? '请先指定供应商' : archived ? '归档产品须先恢复' : undefined)} data-ai-sensitive="false" onClick={() => go('procurement', undefined, { section: 'rfq:' + product.supplierId })}>{uiText('询价打样')}</Button>
      </>}
      {(() => {
        const activeCustomerSet = new Set(activeCustomers(w.state).map(c => c.id));
        const isCustomerActive = (cid: string) => canReadCustomers
          ? activeCustomerSet.has(cid)
          : !Boolean(w.state?.market?.relations?.some(rel => rel.customerId === cid && rel.status === 'archived'));
        const manageableSet = buildWritableProductCustomerSet(w.state, w.workspace?.access, session.user?.id || '', { forCustomerCodes: false });
        const canManageCust = (cid?: string) => !cid || !manageableSet || manageableSet.has(cid);
        const boundCustomerId = dev && developmentInitiator(dev.values) === 'customer' ? (dev.customerId || '') : '';
        const boundBlockedReason = boundCustomerId
          ? (!isCustomerActive(boundCustomerId)
              ? '关联客户已停用，请先在关系档案恢复后再发起交易'
              : (!canManageCust(boundCustomerId)
                  ? '关联客户不在当前账号可维护范围内'
                  : (w.state ? relationHoldReason(w.state, { customerId: boundCustomerId }, !canReadCustomers) : '')))
          : '';
        const eligibleCodes = (product.customerCodes ?? []).filter(item => isCustomerActive(item.customerId) && canManageCust(item.customerId));
        const tradeEligibleCodes = eligibleCodes.filter(item => !(w.state && relationHoldReason(w.state, { customerId: item.customerId }, !canReadCustomers)));
        const autoOrderCustomerId = boundCustomerId || (tradeEligibleCodes.length === 1 ? tradeEligibleCodes[0].customerId : undefined);
        return <>
          {product.category !== 'trimming' && <>
            <Button icon={FlaskConical} disabled={archived || !canDevelop} title={uiText(!canDevelop ? '需要开发编辑权限' : archived ? '归档产品须先恢复' : undefined)} onClick={() => go('development/new', 'product:'+product.id, { section: product.category === 'fabric' ? 'fabric' : 'garment', ...(eligibleCodes.length === 1 ? { customerId: eligibleCodes[0].customerId } : {}) })}>{uiText("再次开发")}</Button>
            <Button icon={ShoppingCart} disabled={archived || !canOrder || Boolean(boundBlockedReason)} title={uiText(!canOrder ? '需要订单编辑权限' : archived ? '归档产品须先恢复' : boundBlockedReason || '以本档案为来源创建订单')} onClick={() => go('orders/new', 'product:' + product.id, { section: product.category, ...(autoOrderCustomerId ? { customerId: autoOrderCustomerId } : {}) })}>{uiText("复购下单")}</Button>
          </>}
          <Button icon={FileText} disabled={archived || !canQuote || Boolean(boundBlockedReason)} title={uiText(!canQuote ? '需要报价编辑权限' : archived ? '归档产品须先恢复' : boundBlockedReason || '新建报价并带入本档案')} onClick={() => go('quotations', undefined, { section: 'product:' + product.id })}>{uiText("加入报价")}</Button>
        </>;
      })()}
    </div>
    {editing && <CustomerCodeDialog key={`codes:${product.id}`} product={product} snap={editingSnap} revLock={revLock} onClose={() => { setEditing(false); setEditingSnap(null); }} />}
  </div>;
}

type SharedRevLock = ReturnType<typeof useRevisionLock>;
function CustomerCodeDialog({ product, snap: propSnap, revLock, onClose }: { product: MarketProduct; snap: LockSnapshot | null; revLock: SharedRevLock; onClose: () => void }) {
  useInterfaceLanguage();
  const w = useMistWorkspace();
  const session = useMistSession();
  const customers = w.state?.customers || [];
  const writableCustomerSet = React.useMemo(
    () => buildWritableProductCustomerSet(w.state, w.workspace?.access, session.user?.id || '', { forCustomerCodes: true }),
    [w.workspace?.access, w.state, session.user?.id],
  );
  const canManageCustomer = (customerId: string) => !writableCustomerSet || writableCustomerSet.has(customerId);
  const [rows, setRows] = React.useState(() => product.customerCodes?.map(c => ({ customerId: c.customerId, code: c.code })) || []);
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
  const lockRef = React.useRef<symbol | null>(null);
  const liveRef = React.useRef(true);
  const openedSnapRef = React.useRef<LockSnapshot | null>(propSnap);
  React.useLayoutEffect(() => {
    if (openedSnapRef.current === null) {
      openedSnapRef.current = propSnap ?? revLock.capture();
    }
  }, [propSnap, revLock.capture]);
  React.useEffect(() => {
    liveRef.current = true;
    return () => { liveRef.current = false; };
  }, []);
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const hiddenDialogNames = React.useMemo(
    () => (w.state ? collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskDialogText = (raw: string | null | undefined) => (raw ? replaceHiddenCounterpartyNames(raw, hiddenDialogNames) : '');
  const canWrite = session.hasPermission('products:write') && canReadCustomers;
  const currentSnapshot = React.useMemo(() => stableJson(rows.map(r => ({ customerId: r.customerId, code: r.code }))), [rows]);
  const [initialSnapshot] = React.useState(currentSnapshot);
  const dirty = canWrite && !w.pending && !w.pendingCreate && currentSnapshot !== initialSnapshot;
  const unsaved = useUnsavedGuard({ dirty });
  const requestClose = () => {
    if (lockRef.current || busy) return;
    unsaved.guard(onClose);
  };
  const submitBlocked = busy || w.saving || !!w.pending || !!w.pendingCreate || !canWrite;
  React.useEffect(() => {
    if (!canWrite && !busy && !lockRef.current) {
      unsaved.release();
      onClose();
    }
  }, [canWrite, busy, onClose, unsaved.release]);
  const free = canReadCustomers ? activeCustomers(w.state).filter(c => canManageCustomer(c.id) && !rows.some(r => r.customerId === c.id)) : [];
  const save = async () => {
    if (lockRef.current || submitBlocked) return;
    if (rows.some(r => !r.code.trim())) { setError('请填写每个客户的编码，或删除空行'); return; }
    const snap = propSnap ?? openedSnapRef.current ?? revLock.capture();
    if (!revLock.isCurrent(snap.scope, snap.epoch)) { onClose(); return; }
    const token = Symbol('customer-code-save');
    lockRef.current = token;
    setBusy(true); setError('');
    const wasDirty = dirty;
    if (wasDirty) unsaved.release();
    try {
      const command: MistCommand = { type: 'market.product.save', payload: { id: product.id, input: { ...productSaveInput(product), customerCodes: rows.map(r => ({ customerId: r.customerId, code: r.code.trim() })) } } };
      const receipt = snap.expectedRevision !== undefined
        ? await w.run(command, { expectedRevision: snap.expectedRevision })
        : await w.run(command);
      revLock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
      if (liveRef.current && revLock.isCurrent(snap.scope, snap.epoch)) onClose();
    } catch (e) {
      revLock.refreshOnConflict(snap, e);
      if (wasDirty) unsaved.restore();
      if (liveRef.current && revLock.isCurrent(snap.scope, snap.epoch)) setError(e instanceof Error ? e.message : '保存未完成');
    } finally {
      if (lockRef.current === token) lockRef.current = null;
      if (liveRef.current && revLock.isCurrent(snap.scope, snap.epoch)) setBusy(false);
    }
  };
  return <>
    <Dialog open onClose={requestClose} title={uiText("客户编码表")} description={<span>{`${product.sku} · ${maskDialogText(product.name)}`}</span>} footer={<><Button disabled={busy} onClick={requestClose}>{uiText("取消")}</Button><Button variant="primary" disabled={submitBlocked} onClick={save}>{uiText(busy ? '保存中…' : '保存')}</Button></>}>
      <div className="mist-col">
        {rows.map((r, i) => {
          const rowOutOfScope = !canManageCustomer(r.customerId);
          const rowLocked = submitBlocked || rowOutOfScope;
          const rowOptions = !canReadCustomers
            ? [{ value: r.customerId, label: uiText('已隐藏'), preserveLabel: true as const }]
            : rowOutOfScope
              ? [{ value: r.customerId, label: customers.find(c => c.id === r.customerId)?.name || r.customerId, preserveLabel: true as const }]
              : activeCustomers(w.state, r.customerId)
                  .filter(c => canManageCustomer(c.id) && (c.id === r.customerId || !rows.some(x => x.customerId === c.id)))
                  .map(c => ({ value: c.id, label: c.name, preserveLabel: true as const }));
          return <div key={r.customerId} className="mist-row mist-product-code-row">
            <Field label={uiText(i === 0 ? '客户' : '')}><Select aria-label={uiText("客户")} disabled={rowLocked} value={r.customerId} onChange={e => setRows(old => old.map((x, j) => j === i ? { ...x, customerId: e.target.value } : x))} options={rowOptions} /></Field>
            <Field label={uiText(i === 0 ? '客户编码' : '')}><TextInput aria-label={uiText("客户编码")} disabled={rowLocked} value={r.code} maxLength={80} onChange={e => setRows(old => old.map((x, j) => j === i ? { ...x, code: e.target.value } : x))} /></Field>
            <Button icon={Trash2} aria-label={uiText("删除客户编码")} disabled={rowLocked} onClick={() => setRows(old => old.filter((_, j) => j !== i))} />
          </div>;
        })}
        {!rows.length && <EmptyState compact title={uiText("尚未登记")} />}
        <Button icon={Plus} disabled={submitBlocked || !free.length} title={uiText(free.length ? undefined : '所有客户均已登记')} onClick={() => setRows(old => [...old, { customerId: free[0].id, code: '' }])}>{uiText("添加客户编码")}</Button>
        {error && <Banner tone="bad" title={uiText("未保存")} preserveText>{uiText(error)}</Banner>}
      </div>
    </Dialog>
    {unsaved.dialog}
  </>;
}

/** mar56：一个档案可有多家供应工厂，各自登记报价、MOQ 与交期；价格变动留历史，采购与询价成交价另在各自记录中。 */
function ProductSources({ product, canWrite, revLock, scopeKey }: { product: MarketProduct; canWrite: boolean; revLock: SharedRevLock; scopeKey: string }) {
  useInterfaceLanguage();
  const w = useMistWorkspace(), { go } = useNav();
  const today = supplierBusinessDay(businessNow());
  const market = (w.state as (typeof w.state & { market?: MarketState }) | null)?.market;
  const [editing, setEditing] = React.useState<ModuleEditorSpec | null>(null);
  const sources = product.sources || [];
  const isTrim=product.category==='trimming',session=useMistSession();
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const canReadCustomers = session.hasPermission('relations:read');
  const hiddenSourceNames = React.useMemo(
    () => (w.state ? collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskSourceText = (raw: string | null | undefined) => (raw ? replaceHiddenCounterpartyNames(raw, hiddenSourceNames) : '');
  const sourceHasHiddenConditions = (src: NonNullable<MarketProduct['sources']>[number], hiddenNames = hiddenSourceNames) =>
    Boolean(src.quoteTerms?.conditions && hiddenNames.length && replaceHiddenCounterpartyNames(src.quoteTerms.conditions, hiddenNames, '__HIDDEN__') !== src.quoteTerms.conditions);
  const name = (id: string, masked?: boolean) => (masked || !canReadSuppliers) ? uiText('已隐藏') : (market?.suppliers.find(s => s.id === id)?.name || '供应商已不存在');
  const [viewingTerms,setViewingTerms]=React.useState<string|null>(null);
  const currentOffer=viewingTerms?product.sources?.find(s=>s.supplierId===viewingTerms&&!s.supplierMasked):undefined,terms=currentOffer?.quoteTerms;
  React.useLayoutEffect(() => {
    setEditing(null);
    setViewingTerms(null);
  }, [product.id, scopeKey]);
  const liveRevisionRef = React.useRef(w.workspace?.revision);
  const gLiveRev = validRevision(w.getLiveRevision?.());
  const pLiveRev = validRevision(w.workspace?.revision);
  liveRevisionRef.current = gLiveRev !== undefined && pLiveRev !== undefined ? Math.max(gLiveRev, pLiveRev) : (gLiveRev ?? pLiveRev);
  const runWithLock = async (command: MistCommand, snap: LockSnapshot) => {
    if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('页面状态已切换，请重新打开后操作');
    try {
      const receipt = snap.expectedRevision !== undefined
        ? await w.run(command, { expectedRevision: snap.expectedRevision })
        : await w.run(command);
      revLock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
      return receipt;
    } catch (err) {
      revLock.refreshOnConflict(snap, err);
      throw err;
    }
  };
  const canSeeSourcePrice = canReadSuppliers && (session.hasPermission('procurement:write') || session.hasPermission('reports:admin') || session.hasPermission('pricing:read') || session.hasPermission('sensitive:cost'));
  const canQuote = canWrite && canSeeSourcePrice;
  const canQuoteRef = React.useRef(canQuote);
  canQuoteRef.current = canQuote;
  const liveStateRef = React.useRef(w.state);
  React.useLayoutEffect(() => { liveStateRef.current = w.state; }, [w.state]);
  const liveCanReadSupRef = React.useRef(canReadSuppliers);
  liveCanReadSupRef.current = canReadSuppliers;
  const liveCanReadCustRef = React.useRef(canReadCustomers);
  liveCanReadCustRef.current = canReadCustomers;
  React.useEffect(()=>{if(!canQuote&&!w.saving)setEditing(null);},[canQuote,w.saving]);
  React.useEffect(()=>{if(!canSeeSourcePrice||!canReadSuppliers)setViewingTerms(null);},[canSeeSourcePrice,canReadSuppliers]);
  const writeLocked = w.saving || !!w.pending || !!w.pendingCreate;
  const canSeePurchasePrice=session.hasPermission('procurement:write')||session.hasPermission('reports:admin');
  const canOpenProcurement=!session.canAccessView||session.canAccessView('procurement' as Parameters<NonNullable<typeof session.canAccessView>>[0]);
  const purchases = (w.state?.fulfillment.purchases || []).filter(p => p.state === 'approved' && Boolean(p.supplierId) && (sources.some(s => !s.supplierMasked && Boolean(s.supplierId) && s.supplierId === p.supplierId) || (!product.supplierMasked && Boolean(product.supplierId) && p.supplierId === product.supplierId)) && product.sku && (p.description || '').toLowerCase().includes(product.sku.toLowerCase()));
  const spec = (src?: NonNullable<MarketProduct['sources']>[number]): ModuleEditorSpec => {
    const snap = revLock.capture();
    let selfUploaded = 0;
    const supplierSourceBlocker = (liveState: typeof w.state, sid: string, hideName: boolean) => {
      if (!liveState || !sid) return '';
      const sup = liveState.market.suppliers.find(s => s.id === sid);
      if (!sup) return '所选供应商不可用';
      const day = supplierBusinessDay(businessNow());
      const unavail = productionSupplierUnavailableReason(sup, day);
      if (unavail) return hideName ? '所选供应商当前不可用' : unavail;
      const arch = supplierRelationArchivedReason(liveState, sid, hideName);
      if (arch) return arch;
      const held = relationHoldReason(liveState, { supplierId: sid }, hideName);
      if (held) return held;
      return '';
    };
    const buildSourceOptions = () => {
      const liveState = liveStateRef.current ?? w.state;
      const liveCanRead = liveCanReadSupRef.current;
      const liveSuppliers = liveState?.market.suppliers || market?.suppliers || [];
      const liveSources = liveState?.market.products?.find(p => p.id === product.id)?.sources ?? sources;
      if (!liveCanRead) {
        return [
          { value: '', label: '请选择' },
          ...(src ? [{ value: src.supplierId, label: uiText('已隐藏'), preserveLabel: true }] : []),
        ];
      }
      return [
        { value: '', label: '请选择' },
        ...liveSuppliers
          .filter(s => s.id === src?.supplierId || !supplierSourceBlocker(liveState, s.id, false))
          .filter(s => !!src || !liveSources.some(x => x.supplierId === s.id))
          .map(s => ({ value: s.id, label: s.name, preserveLabel: true })),
      ];
    };
    return { title: src ? `更新 ${name(src.supplierId)} 报价` : '添加供应来源', submitLabel: '保存',
      onFilesUploaded: count => { if (revLock.isCurrent(snap.scope, snap.epoch) && count > 0) selfUploaded += count; },
      initialValues: { supplierId: src?.supplierId || '', supplierCode: src?.supplierCode || '', price: src?.price || '', currency: src?.currency || product.currency, moq: src?.moq || '', leadDays: src?.leadDays || '', note: '',quoteDate:src?.quoteTerms?.date||'',priceUnit:src?.quoteTerms?.unit||product.unit,moqUnit:src?.quoteTerms?.moqUnit||product.unit,conditions:src?.quoteTerms?.conditions||'',quoteFiles:(src?.quoteTerms?.fileIds||[]).join(',') },
      fields: [{ key: 'supplierId', label: '供应商', type: 'select', required: true, readonly: !!src, options: buildSourceOptions(), optionsOf: buildSourceOptions },
        { key: 'supplierCode', label: '供应商编码' }, { key: 'price', label: isTrim?'供应报价':ui`报价（每${uiUnit(product.unit)}）`, type: 'number', required: true, min: 0.0001, step: '0.0001' }, { key: 'currency', label: '币种', required: true },
        { key: 'moq', label: isTrim?'起订量':ui`MOQ（${uiUnit(product.unit)}）`, type: 'number', min: 0, step: '0.0001' }, { key: 'leadDays', label: '交期（天）', type: 'number', min: 0, max: 365, step: 1 }, ...(isTrim?[
          {key:'quoteDate',label:'报价日期',type:'date' as const,required:true},{key:'priceUnit',label:'计价单位',required:true},
          {key:'moqUnit',label:'起订量单位',requiredIf:(v:Record<string,unknown>)=>!!String(v.moq||'')},
          {key:'conditions',label:'适用条件',type:'textarea' as const},{key:'quoteFiles',label:'报价依据附件',type:'files' as const}
        ]:[]),{ key: 'note', label: '说明', type: 'textarea' }],
      submit: async v => {
        if (!canQuoteRef.current) throw new Error('没有维护供应来源报价的权限');
        const liveState = liveStateRef.current ?? w.state;
        if (src) {
          const liveHidden = liveState ? collectHiddenTextTokens(liveState, {
            canReadCustomers: liveCanReadCustRef.current,
            canReadSuppliers: liveCanReadSupRef.current,
          }, hiddenSideContactData(liveState, liveCanReadCustRef.current, liveCanReadSupRef.current).hiddenTerms) : [];
          const liveProd = liveState?.market.products?.find(p => p.id === product.id);
          const liveSrc = liveProd?.sources?.find(s => s.supplierId === src.supplierId) ?? src;
          if (sourceHasHiddenConditions(src, liveHidden) || sourceHasHiddenConditions(liveSrc, liveHidden)) {
            throw new Error('当前账号无权查看该报价条件包含的保密信息，暂不可编辑');
          }
        }
        const chosenSupplierId = String(v.supplierId ?? '').trim();
        if (!src || chosenSupplierId !== src.supplierId) {
          const blocker = supplierSourceBlocker(liveState, chosenSupplierId, !liveCanReadSupRef.current);
          if (blocker) throw new Error(blocker);
        }
        if (isTrim) {
          const quoteDate = String(v.quoteDate ?? '').trim();
          if (!isCalendarDay(quoteDate)) {
            throw new Error('报价日期须为有效日期（YYYY-MM-DD）');
          }
        }
        const rawPrice = String(v.price ?? '').trim();
        if (!/^\d{1,12}(\.\d{1,4})?$/.test(rawPrice) || !(Number(rawPrice) > 0)) {
          throw new Error('供应报价须为大于 0 的有效数字（最多四位小数）');
        }
        const rawMoq = String(v.moq ?? '').trim();
        if (rawMoq !== '' && (!/^\d{1,12}(\.\d{1,4})?$/.test(rawMoq) || !Number.isFinite(Number(rawMoq)))) {
          throw new Error('起订量须为非负有效数字（最多四位小数）');
        }
        const rawLead = String(v.leadDays ?? '').trim();
        let leadDays = 0;
        if (rawLead !== '') {
          if (!/^\d+$/.test(rawLead) || Number(rawLead) < 0 || Number(rawLead) > 365) {
            throw new Error('交期须为 0 至 365 之间的整数');
          }
          leadDays = Number(rawLead);
        }
        const liveG = validRevision(w.getLiveRevision?.());
        const liveBest = liveG !== undefined && liveRevisionRef.current !== undefined ? Math.max(liveG, liveRevisionRef.current) : (liveG ?? liveRevisionRef.current);
        const liveRev = revLock.resolveRevision(liveBest);
        if (snap.expectedRevision !== undefined && selfUploaded > 0 && liveRev === snap.expectedRevision + selfUploaded) {
          snap.expectedRevision = liveRev;
          selfUploaded = 0;
        }
        try {
          return await runWithLock({ type: 'market.product.source.save', payload: { ...(isTrim?{quoteTerms:{date:String(v.quoteDate||''),unit:String(v.priceUnit||''),moqUnit:String(v.moqUnit||''),conditions:String(v.conditions||''),fileIds:moduleFileIds(v.quoteFiles)}}:{}), productId: product.id, supplierId: chosenSupplierId, supplierCode: String(v.supplierCode ?? ''), price: rawPrice, currency: String(v.currency ?? ''), moq: rawMoq, leadDays, note: String(v.note ?? '') } }, snap);
        } catch (err) {
          if (isRevisionConflictError(err)) selfUploaded = 0;
          throw err;
        }
      } };
  };
  const removeSpec = (src: NonNullable<MarketProduct['sources']>[number]): ModuleEditorSpec => {
    const snap = revLock.capture();
    return { title: `移除 ${name(src.supplierId)}`, submitLabel: '移除', submitVariant: 'danger', initialValues: { reason: '' }, fields: [{ key: 'reason', label: '移除原因', type: 'textarea', required: true }],
      submit: v => {
        if (!canQuoteRef.current) throw new Error('没有移除供应来源的权限');
        return runWithLock({ type: 'market.product.source.remove', payload: { productId: product.id, supplierId: src.supplierId, reason: String(v.reason ?? '') } }, snap);
      } };
  };
  return <section className="mist-product-section" aria-label={uiText('供应来源')}>
    <CardHeader title={uiText('供应来源')} tools={canQuote ? <Button size="sm" icon={Plus} disabled={writeLocked} onClick={() => setEditing(spec())}>{uiText('添加')}</Button> : undefined} />
    {sources.length ? <DataTable ariaLabel={uiText('供应来源')} rows={sources.map((src, idx) => ({ ...src, _rowKey: src.supplierId ? `${src.supplierId}:${idx}` : `masked:${idx}` }))} rowKey={r => r._rowKey} density="compact" columns={[
      { key: 'supplier', header: '供应商', width: 'minmax(140px,1fr)', render: r => <span>{name(r.supplierId, r.supplierMasked)}{!(r.supplierMasked || !canReadSuppliers) && r.supplierCode ? <small className="mist-cell-sub">{r.supplierCode}</small> : null}</span> },
      { key: 'price', header: '报价', width: '150px', align: 'right', render: r => (r.priceMasked || !canSeeSourcePrice) ? <span className="mist-muted">{uiText('已隐藏')}</span> : r.quoteTerms?<Button size="sm" variant="quiet" onClick={()=>setViewingTerms(r.supplierId)}>{r.currency} {r.price} / {uiUnit(r.quoteTerms.unit)}</Button>:<span className="mist-num">{r.currency} {r.price}</span> },
      { key: 'terms', header: 'MOQ / 交期', width: '120px', render: r => { const moqUnit = uiUnit(r.quoteTerms?.moqUnit || product.unit); return <span>{[r.moq && (moqUnit ? `${r.moq} ${moqUnit}` : `${r.moq}`), r.leadDays ? ui`${r.leadDays} 天` : ''].filter(Boolean).join(' · ') || '—'}</span>; } },
      { key: 'act', header: '', width: '140px', render: r => {
        const condHidden = sourceHasHiddenConditions(r);
        return canQuote && !(r.supplierMasked || !canReadSuppliers) ? <span className="mist-row">{!(r.priceMasked || !canSeeSourcePrice) && <Button size="sm" variant="quiet" disabled={writeLocked || condHidden} title={condHidden ? uiText('当前账号无权查看该报价条件包含的保密信息，暂不可编辑') : undefined} onClick={() => setEditing(spec(r))}>{uiText('更新报价')}</Button>}<Button size="sm" variant="quiet" disabled={writeLocked} onClick={() => setEditing(removeSpec(r))}>{uiText('移除')}</Button></span> : null;
      } },
    ]} /> : <EmptyState compact title={uiText('未登记其他供应来源')} />}
    {currentOffer&&terms&&<Dialog open title={name(currentOffer.supplierId, currentOffer.supplierMasked)+' · '+uiText('供应报价')} preserveTitle onClose={()=>setViewingTerms(null)}>
      <KeyValue items={[{label:'报价日期',value:terms.date},{label:'供应报价',value:(currentOffer.priceMasked||!canSeeSourcePrice)?uiText('已隐藏'):currentOffer.currency+' '+currentOffer.price+' / '+uiUnit(terms.unit)},
        ...(currentOffer.moq?[{label:'起订量',value:currentOffer.moq+(uiUnit(terms.moqUnit)?' '+uiUnit(terms.moqUnit):'')}]:[]),...(!(currentOffer.priceMasked||!canSeeSourcePrice)&&terms.conditions?[{label:'适用条件',value:maskSourceText(terms.conditions)}]:[])]}/>
      {!(currentOffer.priceMasked||!canSeeSourcePrice)&&terms.fileIds.map(id=>{const file=w.state?.files.find(f=>f.id===id);return file?<FileName key={id} file={file} files={terms.fileIds.map(x=>w.state?.files.find(f=>f.id===x))} formatName={maskSourceText}/>:null;})}
    </Dialog>}
    {!!product.priceHistory?.length && canSeeSourcePrice && <KeyValue items={product.priceHistory.slice().reverse().slice(0, 8).map(h => { const masked = Boolean(h.supplierMasked || !canReadSuppliers || product.costMasked || sources.find(s => !s.supplierMasked && s.supplierId && s.supplierId === h.supplierId)?.priceMasked); return { label: `${safeBusinessDate(h.at)} · ${name(h.supplierId, h.supplierMasked)}`, value: masked ? uiText('已隐藏') : h.from ? `${h.from} → ${h.to}` : h.to }; })} />}
    {!!purchases.length && <div className="mist-row" style={{ flexWrap: 'wrap', gap: 6 }}>{purchases.slice(0, 6).map(p => { const supLabel = canReadSuppliers ? p.supplier : uiText('已隐藏'); return canOpenProcurement ? <Button key={p.id} size="sm" variant="quiet" onClick={() => go('procurement', p.id)}>{p.code} · {supLabel}{p.priceMasked || !canSeePurchasePrice ? '' : ` · ${p.price} ${p.currency}`}</Button> : <span key={p.id} className="mist-note">{p.code} · {supLabel}{p.priceMasked || !canSeePurchasePrice ? '' : ` · ${p.price} ${p.currency}`}</span>; })}</div>}
    <ModuleEditorDialog spec={canQuote || w.saving ? editing : null} onClose={() => setEditing(null)} />
  </section>;
}

